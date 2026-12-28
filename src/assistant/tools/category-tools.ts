import { z } from 'zod'
import { AppError } from '../../errors/AppError'
import { getPeriodKeyForDate, getPlanPeriod } from '../../utils/plan-period'
import { ReadTool, ToolContext } from '../types'
import { ownCategories, readableOptions, reviewCategories } from './category-match'
import { isFuturePeriod, isoDate, money, monthKey, monthsEndingAt, periodInput, RangeInput, rangeInput, rangeView, resolvePeriod, resolveRange, STATUS_LABEL, TYPE_LABEL } from './format'
import type { ReadToolServices } from './read-tools'
import { filterRows, groupRows, QueryRow, resolveNamed } from './transaction-query'

// Tools de categoria: a visão de uma categoria, a conferência do que já foi
// classificado e a tela de Regras.

const HISTORY_MONTHS = 6
const MAX_DOUBTS = 40
const MAX_RULES = 100

function amountRange(rule: { minAmount: number | null; maxAmount: number | null }) {
    return {
        ...(rule.minAmount !== null ? { valor_minimo: rule.minAmount } : {}),
        ...(rule.maxAmount !== null ? { valor_maximo: rule.maxAmount } : {}),
    }
}

export function buildCategoryTools(s: ReadToolServices): ReadTool[] {
    const detalheDaCategoria: ReadTool<{ categoria: string; ano?: number; mes?: number }> = {
        name: 'detalhe_da_categoria',
        label: 'Abrindo a categoria',
        kind: 'read',
        description:
            'Tudo sobre UMA categoria num mês: total pago e pendente, os 3 meses anteriores e a média deles, quanto estava planejado, onde foi gasto, os maiores lançamentos e as regras dela. Use para "como está minha categoria X?", "gastei mais que o normal em X?". Para só um total, ou outro período, use somar_lancamentos.',
        input: z.strictObject({
            categoria: z.string().min(1).max(80).describe('Nome (ou id) da categoria.'),
            ...periodInput,
        }),
        async run(ctx, input) {
            const period = resolvePeriod(ctx, input)
            if (isFuturePeriod(ctx, period)) throw new AppError('Esse mês ainda não chegou.')
            const all = await s.categories.findAll(ctx.accountId)
            const found = resolveNamed('a categoria', input.categoria, readableOptions(all, ctx.accountId, input.categoria))
            const category = all.find((c) => c.id === found.id)!

            const months = monthsEndingAt(period.year, period.month, 4)
            const start = getPlanPeriod(months[0].year, months[0].month, ctx.monthStartDay).start
            const current = getPlanPeriod(period.year, period.month, ctx.monthStartDay)
            const [transactions, rules, plan] = await Promise.all([
                s.stats.getTransactionsBetween(ctx.accountId, start, current.end),
                s.rules.list(ctx.accountId),
                category.type === 'EXPENSE' && !category.excludedFromTotals ? s.plans.getPlan(ctx.accountId, period.year, period.month, ctx.now) : null,
            ])
            const rows = filterRows(
                transactions,
                { categoria: category.id, ...(category.isRefund ? {} : { tipo: TYPE_LABEL[category.type] }) },
                { categories: all, cards: [] },
            )
            // Estorno vira gasto negativo para somar; na própria categoria ele é o que voltou.
            const sum = (list: QueryRow[]) => money(list.reduce((acc, r) => acc + r.amount, 0) * (category.isRefund ? -1 : 1))
            const byMonth = months.map((m) => {
                const key = monthKey(m)
                return { mes: key, rows: rows.filter((r) => monthKey(getPeriodKeyForDate(new Date(r.raw.date), ctx.monthStartDay)) === key) }
            })
            const now = byMonth[3].rows
            const previous = byMonth.slice(0, 3)
            const planned = plan?.groups.flatMap((g) => g.categories.map((c) => ({ group: g.name, ...c }))).find((c) => c.categoryId === category.id)
            const pending = now.filter((r) => r.raw.status === 'PENDING')

            return {
                categoria: category.name,
                tipo: TYPE_LABEL[category.type],
                ...(category.excludedFromTotals ? { fora_dos_totais: 'transferência ou pagamento de fatura: não conta como gasto nem receita' } : {}),
                periodo: rangeView(ctx, current),
                total: sum(now),
                pago: money(sum(now) - sum(pending)),
                pendente: sum(pending),
                quantidade: now.length,
                meses_anteriores: previous.map((m) => ({ mes: m.mes, total: sum(m.rows), quantidade: m.rows.length })),
                media_3_meses_anteriores: money(previous.reduce((acc, m) => acc + sum(m.rows), 0) / 3),
                ...(plan && planned
                    ? {
                        plano: {
                            grupo: planned.group,
                            planejado: money(planned.committed + planned.plannedVariable),
                            resta: money(planned.committed + planned.plannedVariable - planned.spent),
                            confirmado: plan.status === 'CONFIRMED' || plan.status === 'CLOSED',
                        },
                    }
                    : {}),
                ...(category.excludedFromTotals ? {} : { onde: groupRows(ctx, now, 'descricao').slice(0, 8) }),
                maiores: [...now]
                    .sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount))
                    .slice(0, 5)
                    .map(({ raw: t }) => ({ id: t.id, data: isoDate(t.date), descricao: t.description, valor: money(t.amount), status: STATUS_LABEL[t.status] })),
                regras: rules.filter((r) => r.categoryId === category.id).slice(0, 20).map((r) => ({ texto: r.merchantKey, ...amountRange(r) })),
            }
        },
    }

    const conferirCategorias: ReadTool<RangeInput> = {
        name: 'conferir_categorias',
        label: 'Conferindo as categorias',
        kind: 'read',
        description:
            'Procura lançamentos que parecem estar na categoria ERRADA num período: os que contrariam uma regra da pessoa ou o que ela costuma usar para a mesma loja. Devolve a categoria atual, a esperada, o motivo e o id para corrigir com classificar_lancamentos. São suspeitas: mostre e pergunte antes de propor. Para os que estão sem categoria, use a_classificar.',
        input: z.strictObject(rangeInput),
        async run(ctx, input) {
            const range = resolveRange(ctx, input)
            const first = getPeriodKeyForDate(range.start, ctx.monthStartDay)
            const oldest = monthsEndingAt(first.year, first.month, HISTORY_MONTHS + 1)[0]
            const [transactions, allCategories, rules, terms] = await Promise.all([
                s.stats.getTransactionsBetween(ctx.accountId, getPlanPeriod(oldest.year, oldest.month, ctx.monthStartDay).start, range.end),
                s.categories.findAll(ctx.accountId),
                s.rules.list(ctx.accountId),
                s.rules.getGenericTerms(ctx.accountId),
            ])
            // Só o que é desta conta pode ser corrigido por aqui.
            const own = transactions.filter((t) => t.userId === ctx.accountId)
            const isInPeriod = (t: { date: Date }) => new Date(t.date).getTime() >= range.start.getTime()
            const review = reviewCategories({
                transactions: own,
                isInPeriod,
                rules,
                categories: ownCategories(allCategories, ctx.accountId),
                genericTerms: terms.terms,
            })
            return {
                periodo: rangeView(ctx, range),
                conferidos: review.checked,
                sem_categoria: own.filter((t) => isInPeriod(t) && !t.categoryId && t.status !== 'CANCELLED').length,
                suspeitos: review.doubts.length,
                ...(review.doubts.length > MAX_DOUBTS ? { mostrando: MAX_DOUBTS } : {}),
                lancamentos: review.doubts.slice(0, MAX_DOUBTS).map(({ transaction: t, expected, reason }) => ({
                    id: t.id,
                    data: isoDate(t.date),
                    descricao: t.description,
                    valor: money(t.amount),
                    categoria_atual: t.category?.name ?? null,
                    categoria_esperada: expected.name,
                    motivo: reason,
                    ...(t.categorizedBy === 'MANUAL' ? { escolhida_pela_pessoa: true } : {}),
                })),
                lojas_em_mais_de_uma_categoria: review.split.slice(0, 10).map((g) => ({
                    loja: g.name,
                    categorias: g.counts.map((c) => ({ categoria: c.category, vezes: c.count })),
                })),
            }
        },
    }

    const regrasDeCategoria: ReadTool<Record<string, never>> = {
        name: 'regras_de_categoria',
        label: 'Lendo suas regras',
        kind: 'read',
        description:
            'A tela Regras: cada regra "sempre colocar X em Y", quantas vezes já foi usada, e as regras que o app sugere criar. Use antes de criar_regra_de_categoria.',
        input: z.strictObject({}),
        async run(ctx: ToolContext) {
            const [rules, suggestions, categories] = await Promise.all([
                s.rules.list(ctx.accountId),
                s.rules.suggestions(ctx.accountId),
                s.categories.findAll(ctx.accountId),
            ])
            const name = new Map(categories.map((c) => [c.id, c.name]))
            return {
                total: rules.length,
                regras: rules.slice(0, MAX_RULES).map((r) => ({ texto: r.merchantKey, categoria: name.get(r.categoryId) ?? null, ...amountRange(r), vezes_usada: r.hits })),
                sugeridas: suggestions.slice(0, 20).map((r) => ({ texto: r.merchantKey, exemplo: r.label, categoria: name.get(r.categoryId) ?? null, lancamentos: r.count })),
            }
        },
    }

    return [detalheDaCategoria, conferirCategorias, regrasDeCategoria]
}
