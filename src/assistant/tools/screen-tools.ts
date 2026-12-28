import { z } from 'zod'
import { TransactionWithDetails } from '../../types/protocols/transaction-repository.protocol'
import { isCreditSideExpense } from '../../utils/expense-classification'
import { daysInclusive, todayInSaoPaulo } from '../../utils/plan-period'
import { ReadTool, ToolContext } from '../types'
import { isFuturePeriod, isoDate, money, monthKey, periodInput, resolvePeriod, TYPE_LABEL } from './format'
import type { ReadToolServices } from './read-tools'

// Tools que respondem o mesmo que uma tela: Pendentes, Recorrentes e
// Fechamento. O critério é o da tela, para o número do chat bater com o dela.

const MAX_ITEMS = 50
const FREQUENCY = { DAILY: 'diária', WEEKLY: 'semanal', MONTHLY: 'mensal', YEARLY: 'anual' } as const

// Mesma conta da tela (lib/recurring.ts no front): semanal ≈ 4,33×, anual ÷ 12.
const PER_MONTH = { DAILY: 365 / 12, WEEKLY: 52 / 12, MONTHLY: 1, YEARLY: 1 / 12 } as const

const isInstallment = (t: TransactionWithDetails) => !!t.installments && t.installments > 1
const isRecurring = (t: TransactionWithDetails) => t.recurrence !== 'NONE' && !isInstallment(t)
const time = (t: TransactionWithDetails) => new Date(t.date).getTime()
const total = (list: TransactionWithDetails[], type: 'INCOME' | 'EXPENSE') =>
    money(list.filter((t) => t.type === type).reduce((acc, t) => acc + Number(t.amount), 0))

// Ocorrências pendentes de uma mesma recorrência ou parcelamento, da mais
// antiga à mais nova. A primeira não tem parentId: ela é a raiz das outras.
function series(list: TransactionWithDetails[]): TransactionWithDetails[][] {
    const groups = new Map<string, TransactionWithDetails[]>()
    for (const t of [...list].sort((a, b) => time(a) - time(b))) {
        const key = t.parentId || t.id
        groups.set(key, [...(groups.get(key) ?? []), t])
    }
    return [...groups.values()]
}

export function buildScreenTools(s: ReadToolServices): ReadTool[] {
    const pendingOf = async (ctx: ToolContext) => (await s.transactions.findAll(ctx.accountId, { status: 'PENDING' })) as TransactionWithDetails[]

    const contasPendentes: ReadTool<Record<string, never>> = {
        name: 'contas_pendentes',
        label: 'Vendo as contas pendentes',
        kind: 'read',
        description:
            'A tela Pendentes: contas a pagar e a receber, de qualquer mês, separadas em atrasadas, hoje, próximos 7 dias e depois, com os totais. De cada conta fixa ou parcelada, só a próxima. Use para "o que tenho para pagar?" e "tem conta atrasada?". Não inclui compra no crédito: essa está em faturas_dos_cartoes.',
        input: z.strictObject({}),
        async run(ctx) {
            const today = todayInSaoPaulo(ctx.now)
            const outside = (await pendingOf(ctx)).filter((t) => !t.invoiceId && !isCreditSideExpense(t))
            const visible = [
                ...outside.filter((t) => !isRecurring(t) && !isInstallment(t)),
                ...series(outside.filter((t) => isRecurring(t) || isInstallment(t))).map(([next]) => next),
            ].sort((a, b) => time(a) - time(b))

            const buckets = { atrasadas: [], hoje: [], proximos_7_dias: [], depois: [] } as Record<string, TransactionWithDetails[]>
            const todayKey = isoDate(today)!
            for (const t of visible) {
                const key = isoDate(t.date)!
                const days = daysInclusive(today, t.date) - 1
                buckets[key < todayKey ? 'atrasadas' : key === todayKey ? 'hoje' : days <= 7 ? 'proximos_7_dias' : 'depois'].push(t)
            }
            let room = MAX_ITEMS
            const prazos = Object.entries(buckets).filter(([, list]) => list.length > 0).map(([prazo, list]) => {
                const shown = list.slice(0, room)
                room -= shown.length
                return {
                    prazo,
                    a_pagar: total(list, 'EXPENSE'),
                    a_receber: total(list, 'INCOME'),
                    quantidade: list.length,
                    contas: shown.map((t) => ({
                        id: t.id,
                        data: isoDate(t.date),
                        descricao: t.description,
                        valor: money(t.amount),
                        tipo: TYPE_LABEL[t.type],
                        categoria: t.category?.name ?? 'Sem categoria',
                        ...(isInstallment(t) ? { parcela: `${t.currentInstallment}/${t.installments}` } : {}),
                        ...(isRecurring(t) ? { recorrente: true } : {}),
                    })),
                }
            })
            return { hoje: todayKey, a_pagar: total(visible, 'EXPENSE'), a_receber: total(visible, 'INCOME'), quantidade: visible.length, prazos }
        },
    }

    const recorrentesEParcelas: ReadTool<Record<string, never>> = {
        name: 'recorrentes_e_parcelas',
        label: 'Vendo contas fixas e parcelas',
        kind: 'read',
        description:
            'A tela Recorrentes: contas fixas e assinaturas (valor, frequência, próxima data, total por mês) e compras parceladas (parcela atual, quantas faltam, quanto falta pagar). Inclui o que está no cartão. Use para "quanto tenho de conta fixa?", "quais assinaturas?" e "quando acabam as parcelas?".',
        input: z.strictObject({}),
        async run(ctx) {
            const pending = await pendingOf(ctx)
            const fixed = series(pending.filter(isRecurring)).map(([next]) => next)
            const installments = series(pending.filter(isInstallment))
            const perMonth = (type: 'INCOME' | 'EXPENSE') =>
                money(fixed.filter((t) => t.type === type).reduce((acc, t) => acc + Number(t.amount) * PER_MONTH[t.recurrence as keyof typeof PER_MONTH], 0))
            const base = (t: TransactionWithDetails) => ({
                descricao: t.description,
                tipo: TYPE_LABEL[t.type],
                categoria: t.category?.name ?? 'Sem categoria',
                ...(t.card ? { cartao: t.card.name } : {}),
            })
            return {
                fixas_por_mes: { a_pagar: perMonth('EXPENSE'), a_receber: perMonth('INCOME') },
                quantidade_de_fixas: fixed.length,
                fixas: [...fixed].sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, MAX_ITEMS).map((t) => ({
                    ...base(t),
                    valor: money(t.amount),
                    frequencia: FREQUENCY[t.recurrence as keyof typeof FREQUENCY],
                    proxima: isoDate(t.date),
                })),
                parcelas_a_pagar: total(installments.flat(), 'EXPENSE'),
                quantidade_de_parcelados: installments.length,
                parcelados: installments.slice(0, MAX_ITEMS).map((list) => ({
                    ...base(list[0]),
                    valor_da_parcela: money(list[0].amount),
                    proxima_parcela: `${list[0].currentInstallment}/${list[0].installments}`,
                    proxima: isoDate(list[0].date),
                    pendentes: list.length,
                    falta: money(list.reduce((acc, t) => acc + Number(t.amount), 0)),
                    ultima: isoDate(list[list.length - 1].date),
                })),
            }
        },
    }

    const fechamentoDoMes: ReadTool<{ ano?: number; mes?: number }> = {
        name: 'fechamento_do_mes',
        label: 'Olhando o fechamento do mês',
        kind: 'read',
        description:
            'O fechamento de um mês contra o plano: orçamento, planejado, gasto (pago e pendente), quanto do planejado foi usado, o que sobrou e os desejos sem decisão. Use para "como fechei o mês?" e "quanto sobrou?".',
        input: z.strictObject(periodInput),
        async run(ctx, input) {
            const period = resolvePeriod(ctx, input)
            if (isFuturePeriod(ctx, period)) return { erro: 'Esse mês ainda não chegou.' }
            const { summary, pendingWishes } = await s.plans.getClosingSummary(ctx.accountId, period.year, period.month, ctx.now)
            return {
                mes: monthKey(period),
                ainda_em_andamento: monthKey(period) >= monthKey(ctx.currentPeriod),
                orcamento: money(summary.budgetAmount),
                planejado: money(summary.plannedTotal),
                gasto: money(summary.spentTotal),
                percentual_do_planejado: summary.plannedTotal > 0 ? Math.round(summary.adherencePct) : null,
                guardado_das_semanas: money(summary.savedFromWeeks),
                sobra: money(summary.leftover),
                desejos_sem_decisao: pendingWishes.map((w) => ({ nome: w.name, valor_estimado: money(w.estimatedAmount) })),
            }
        },
    }

    return [contasPendentes, recorrentesEParcelas, fechamentoDoMes]
}
