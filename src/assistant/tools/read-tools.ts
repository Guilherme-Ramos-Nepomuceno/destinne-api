import { z } from 'zod'
import { IStatsUseCase } from '../../types/usecases/stats.usecase'
import { ICategoryUseCase } from '../../types/usecases/category.usecase'
import { ICardUseCase } from '../../types/usecases/card.usecase'
import { IPlanUseCase } from '../../types/usecases/plan.usecase'
import { IGoalUseCase } from '../../types/usecases/goal.usecase'
import { ISavingsUseCase } from '../../types/usecases/savings.usecase'
import { IInboxUseCase } from '../../types/usecases/inbox.usecase'
import { ICategoryRuleUseCase } from '../../types/usecases/category-rule.usecase'
import { ITransactionUseCase } from '../../types/usecases/transaction.usecase'
import { SuggestionConfidence, SuggestionSource } from '../../types/usecases/categorization.usecase'
import { todayInSaoPaulo } from '../../utils/plan-period'
import { effectiveType } from '../../utils/expense-classification'
import { ReadTool, ToolContext } from '../types'
import { readableOptions } from './category-match'
import { buildCategoryTools } from './category-tools'
import {
    STATUS_LABEL,
    TYPE_LABEL,
    isFuturePeriod,
    isoDate,
    money,
    monthKey,
    periodInput,
    rangeView,
    resolvePeriod,
    resolveRange,
} from './format'
import { buildScreenTools } from './screen-tools'
import { filterRows, GROUPINGS, Grouping, groupRows, queryInput, QueryInput, QueryRow, totals } from './transaction-query'

// Tools de leitura: só chamam os services que as telas já usam (mesmo escopo
// de conta, mesmo "mês financeiro") e devolvem um JSON enxuto, em português.
// Nenhuma muda dado.

export interface ReadToolServices {
    stats: Pick<IStatsUseCase, 'getTransactionsBetween' | 'getMonthData' | 'getTotalBalance' | 'getCardInvoices' | 'getCategoryBreakdown'>
    categories: Pick<ICategoryUseCase, 'findAll'>
    cards: Pick<ICardUseCase, 'findAll'>
    plans: Pick<IPlanUseCase, 'getPlan' | 'getWeek' | 'getClosingSummary'>
    goals: Pick<IGoalUseCase, 'findAll'>
    savings: Pick<ISavingsUseCase, 'findAll'>
    inbox: Pick<IInboxUseCase, 'getInbox'>
    rules: Pick<ICategoryRuleUseCase, 'list' | 'suggestions' | 'getGenericTerms'>
    transactions: Pick<ITransactionUseCase, 'findAll'>
}

// Por que o app sugere a categoria, para o assistente poder explicar.
const SUGGESTION_REASON: Record<SuggestionSource, string> = {
    RULE: 'regra da pessoa',
    HISTORY: 'a pessoa já classificou igual',
    MERCHANT: 'costume nessa loja',
    PLUGGY: 'categoria que veio do banco',
    DICTIONARY: 'palpite pelo nome da loja',
}
const SUGGESTION_CONFIDENCE: Record<SuggestionConfidence, string> = { HIGH: 'alta', MEDIUM: 'média', LOW: 'baixa' }

const MAX_TRANSACTIONS = 50
const DEFAULT_TRANSACTIONS = 20

export function buildReadTools(s: ReadToolServices): ReadTool[] {
    const resumoDoMes: ReadTool<{ ano?: number; mes?: number }> = {
        name: 'resumo_do_mes',
        label: 'Olhando o resumo do mês',
        kind: 'read',
        description:
            'Resumo de um mês financeiro: receitas e despesas pagas, saldo do mês, faturas de cartão ainda a pagar, contas pendentes sem cartão, saldo em conta e total guardado. Use primeiro para perguntas gerais ("como estou esse mês?"). Só mês inteiro; para semana, dia ou intervalo, use somar_lancamentos.',
        input: z.strictObject(periodInput),
        async run(ctx, input) {
            const { year, month } = resolvePeriod(ctx, input)
            const [data, balance] = await Promise.all([
                s.stats.getMonthData(ctx.accountId, year, month),
                s.stats.getTotalBalance(ctx.accountId, year, month),
            ])
            return {
                mes: monthKey({ year, month }),
                receitas_pagas: money(data.income),
                despesas_pagas: money(data.expense),
                saldo_do_mes: money(data.balance),
                quantidade_de_lancamentos: data.transactionCount,
                faturas_a_pagar: money(data.pendingInvoiceTotal),
                faturas_por_cartao: data.pendingInvoiceByCard.map((c) => ({ cartao: c.name, banco: c.bankName, total: money(c.total) })),
                contas_pendentes_sem_cartao: money(data.cardlessPendingTotal),
                pendencias_sem_cartao: data.cardlessPending.slice(0, 30).map((p) => ({
                    descricao: p.description,
                    valor: money(p.amount),
                    data: isoDate(p.date),
                    categoria: p.categoryName,
                    parcela: p.installments ? `${p.currentInstallment}/${p.installments}` : null,
                    recorrente: p.recurrence !== 'NONE',
                })),
                saldo_em_conta: money(balance.checkingBalance),
                saldo_total: money(balance.totalBalance),
                total_guardado: money(balance.totalSavings),
            }
        },
    }

    const gastosPorCategoria: ReadTool<{ ano?: number; mes?: number }> = {
        name: 'gastos_por_categoria',
        label: 'Somando os gastos por categoria',
        kind: 'read',
        description:
            'Total já pago por categoria num mês financeiro inteiro, igual à tela de estatísticas (não inclui o pendente). Para semana, dia, intervalo, vários meses ou incluir o pendente, use somar_lancamentos com agrupar_por "categoria". Para se aprofundar numa categoria só, detalhe_da_categoria.',
        input: z.strictObject(periodInput),
        async run(ctx, input) {
            const { year, month } = resolvePeriod(ctx, input)
            const breakdown = await s.stats.getCategoryBreakdown(ctx.accountId, year, month)
            const categorias = (breakdown.categories).map((c) => ({
                categoria_id: c.categoryId ?? null,
                categoria: c.name,
                tipo: TYPE_LABEL[c.type as 'INCOME' | 'EXPENSE'] ?? c.type,
                total: money(c.total),
                lancamentos: c.count,
                percentual_das_despesas: c.percentageOfTotal != null ? Math.round(c.percentageOfTotal * 10) / 10 : undefined,
            }))
            return { mes: monthKey({ year, month }), categorias }
        },
    }

    const query = async (ctx: ToolContext, input: QueryInput) => {
        const range = resolveRange(ctx, input)
        const [transactions, categories, cards] = await Promise.all([
            s.stats.getTransactionsBetween(ctx.accountId, range.start, range.end),
            input.categoria ? s.categories.findAll(ctx.accountId) : [],
            input.cartao ? s.cards.findAll(ctx.accountId) : [],
        ])
        const options = input.categoria ? readableOptions(categories, ctx.accountId, input.categoria) : []
        return { range, rows: filterRows(transactions, input, { categories: options, cards }) }
    }

    const somarLancamentos: ReadTool<QueryInput & { agrupar_por?: Grouping }> = {
        name: 'somar_lancamentos',
        label: 'Fazendo as contas',
        kind: 'read',
        description:
            'Faz a conta: total de despesas e receitas num período qualquer (dia, semana, mês, intervalo de datas), com filtros e, se quiser, dividido por categoria, cartão, dia, semana, mês ou descrição. Use para todo "quanto gastei", "total", "média" e "compare". Traz só números, sem a lista. `total` = `pago` + `pendente`; para "quanto gastei", responda o total e diga quanto ainda está pendente, se houver. Uma chamada basta: para comparar meses, use quantidade_de_meses com agrupar_por "mes".',
        input: z.strictObject({
            ...queryInput,
            agrupar_por: z.enum(GROUPINGS).optional().describe('Divide o total. "descricao" agrupa por loja ou nome do lançamento.'),
        }),
        async run(ctx, input) {
            const { range, rows } = await query(ctx, input)
            return {
                periodo: rangeView(ctx, range),
                ...totals(rows),
                ...(input.agrupar_por ? { grupos: groupRows(ctx, rows, input.agrupar_por) } : {}),
            }
        },
    }

    const buscarLancamentos: ReadTool<QueryInput & { ordenar_por?: 'recentes' | 'maiores'; limite?: number }> = {
        name: 'buscar_lancamentos',
        label: 'Procurando lançamentos',
        kind: 'read',
        description:
            'Lista os lançamentos um a um, com id. Use quando a pessoa quer ver quais foram, ou quando você precisa dos ids. Para totais, use somar_lancamentos. A soma devolvida já considera tudo o que bateu no filtro, mesmo o que não coube na lista: nunca some a lista você mesmo.',
        input: z.strictObject({
            ...queryInput,
            ordenar_por: z.enum(['recentes', 'maiores']).optional().describe('Padrão: recentes. "maiores" = maior valor primeiro.'),
            limite: z.number().int().min(1).max(MAX_TRANSACTIONS).optional().describe('Quantos listar (padrão 20).'),
        }),
        async run(ctx, input) {
            const { range, rows } = await query(ctx, input)
            const byDate = (a: QueryRow, b: QueryRow) => new Date(b.raw.date).getTime() - new Date(a.raw.date).getTime()
            const sorted = [...rows].sort(input.ordenar_por === 'maiores' ? (a, b) => Math.abs(b.amount) - Math.abs(a.amount) || byDate(a, b) : byDate)
            const shown = sorted.slice(0, input.limite ?? DEFAULT_TRANSACTIONS)
            return {
                periodo: rangeView(ctx, range),
                encontrados: rows.length,
                mostrando: shown.length,
                soma: totals(rows),
                // Campo vazio não vai: numa lista, os nulos eram boa parte do texto.
                lancamentos: shown.map(({ raw: t, excluded }) => ({
                    id: t.id,
                    data: isoDate(t.date),
                    descricao: t.description,
                    valor: money(t.amount),
                    tipo: TYPE_LABEL[effectiveType(t)],
                    status: STATUS_LABEL[t.status],
                    categoria: t.category?.name ?? 'Sem categoria',
                    ...(t.card ? { cartao: t.card.name } : {}),
                    ...(t.installments ? { parcela: `${t.currentInstallment}/${t.installments}` } : {}),
                    ...(excluded ? { fora_da_soma: true } : {}),
                })),
            }
        },
    }

    const planoDoMes: ReadTool<{ ano?: number; mes?: number }> = {
        name: 'plano_do_mes',
        label: 'Abrindo o plano do mês',
        kind: 'read',
        description:
            'O planejamento do mês: orçamento, renda recebida e a receber, quanto foi planejado e gasto por grupo e por categoria (com a média dos últimos 3 meses), margem livre, desejos do mês e o que sobra. Use para "estou dentro do plano?" e "onde estou estourando?".',
        input: z.strictObject(periodInput),
        async run(ctx, input) {
            const { year, month } = resolvePeriod(ctx, input)
            if (isFuturePeriod(ctx, { year, month })) return { erro: 'Ainda não há plano para esse mês.' }
            const plan = await s.plans.getPlan(ctx.accountId, year, month, ctx.now)
            return {
                mes: monthKey({ year, month }),
                periodo: `${plan.periodStart} a ${plan.periodEnd}`,
                status: plan.status,
                orcamento: plan.budgetAmount != null ? money(plan.budgetAmount) : null,
                orcamento_sugerido: money(plan.suggestedBudget),
                renda: {
                    recebida: money(plan.income.received),
                    a_receber: money(plan.income.pendingAhead),
                    atrasada: money(plan.income.pendingLate),
                },
                grupos: plan.groups.map((g) => ({
                    grupo: g.name,
                    planejado: money(g.planned),
                    gasto: money(g.spent),
                    categorias: g.categories.map((c) => ({
                        categoria_id: c.categoryId,
                        categoria: c.name,
                        compromissos_fixos: money(c.committed),
                        planejado_variavel: money(c.plannedVariable),
                        gasto: money(c.spent),
                        media_3_meses: money(c.average3m),
                    })),
                })),
                sem_categoria_gasto: money(plan.uncategorized.spent),
                margem_livre: money(plan.freeMargin),
                desejos: plan.wishes.map((w) => ({ nome: w.name, valor_estimado: money(w.estimatedAmount), status: w.status, cabe: w.fits })),
                sobra_prevista: money(plan.leftover),
            }
        },
    }

    const semanaAtual: ReadTool<Record<string, never>> = {
        name: 'semana_atual',
        label: 'Vendo a sua semana',
        kind: 'read',
        description:
            'O limite da semana atual: quanto pode gastar, quanto já gastou, quanto sobra por dia e se o ritmo do mês está acima ou abaixo do planejado.',
        input: z.object({}),
        async run(ctx) {
            const { year, month } = ctx.currentPeriod
            const week = await s.plans.getWeek(ctx.accountId, year, month, isoDate(todayInSaoPaulo(ctx.now)) ?? undefined, ctx.now)
            if (!week.enabled) return { limite_semanal: 'desligado', semana: `${week.weekStart} a ${week.weekEnd}` }
            return {
                limite_da_semana: money(week.limit),
                gasto_na_semana: money(week.spentThisWeek),
                disponivel: money(week.available),
                por_dia_restante: money(week.perDayRemaining),
                dias_restantes: week.daysLeftInWeek,
                ritmo: { UNDER: 'abaixo do previsto', ON_TRACK: 'dentro do previsto', OVER: 'acima do previsto' }[week.paceStatus],
                projecao_do_mes: {
                    gasto_variavel_projetado: money(week.monthPace.projectedVariableSpend),
                    diferenca_para_o_plano: money(week.monthPace.projectedDiff),
                },
                tem_plano: week.hasPlan,
            }
        },
    }

    const faturasDosCartoes: ReadTool<{ ano?: number; mes?: number }> = {
        name: 'faturas_dos_cartoes',
        label: 'Conferindo as faturas',
        kind: 'read',
        description: 'Faturas dos cartões de crédito num mês: total, quanto ainda está pendente e quantos lançamentos pendentes, por cartão.',
        input: z.strictObject(periodInput),
        async run(ctx, input) {
            const { year, month } = resolvePeriod(ctx, input)
            const invoices = await s.stats.getCardInvoices(ctx.accountId, year, month)
            return {
                mes: monthKey({ year, month }),
                faturas: invoices.map((i) => ({
                    cartao_id: i.card.id,
                    cartao: i.card.name,
                    banco: i.card.bankName,
                    vencimento_dia: i.card.dueDate,
                    limite: i.card.limit != null ? money(i.card.limit) : null,
                    total: money(i.total),
                    pendente: money(i.totalPending),
                    lancamentos_pendentes: i.pendingCount,
                })),
            }
        },
    }

    const listarCategorias: ReadTool<Record<string, never>> = {
        name: 'listar_categorias',
        label: 'Lendo suas categorias',
        kind: 'read',
        description: 'Nomes e tipos (receita ou despesa) das categorias da conta. As outras ferramentas aceitam o nome; use esta para escolher a categoria certa ou mostrar a lista.',
        input: z.strictObject({}),
        async run(ctx) {
            const categories = await s.categories.findAll(ctx.accountId)
            return categories.map((c) => ({
                id: c.id,
                nome: c.name,
                tipo: TYPE_LABEL[c.type],
                ...(c.excludedFromTotals ? { fora_dos_totais: true } : {}),
            }))
        },
    }

    const listarCartoes: ReadTool<Record<string, never>> = {
        name: 'listar_cartoes',
        label: 'Lendo seus cartões e contas',
        kind: 'read',
        description: 'Cartões e contas com id, tipo, saldo calculado, limite e a fatura aberta (cartão de crédito).',
        input: z.object({}),
        async run(ctx) {
            const cards = await s.cards.findAll(ctx.accountId)
            return cards.map((c) => ({
                id: c.id,
                nome: c.name,
                banco: c.bankName,
                tipo: { CARD: 'cartão', CHECKING: 'conta corrente', SAVINGS: 'poupança' }[c.kind] ?? c.kind,
                credito: c.hasCredit,
                debito: c.hasDebit,
                saldo_calculado: money(c.calculatedBalance),
                limite: c.limit != null ? money(c.limit) : null,
                fatura_aberta: c.openInvoice
                    ? { mes: `${c.openInvoice.year}-${String(c.openInvoice.month).padStart(2, '0')}`, total: money(c.openInvoice.total), vencimento: c.openInvoice.dueDate }
                    : null,
            }))
        },
    }

    const objetivosEReservas: ReadTool<Record<string, never>> = {
        name: 'objetivos_e_reservas',
        label: 'Olhando objetivos e reservas',
        kind: 'read',
        description: 'Objetivos (meta, quanto já está separado, prazo) e reservas (quanto tem guardado em cada uma).',
        input: z.object({}),
        async run(ctx) {
            const [goals, savings] = await Promise.all([s.goals.findAll(ctx.accountId), s.savings.findAll(ctx.accountId)])
            return {
                objetivos: goals.map((g) => ({
                    id: g.id,
                    nome: g.name,
                    meta: money(g.targetAmount),
                    separado: money(g.currentAmount),
                    falta: money(Math.max(0, g.targetAmount - g.currentAmount)),
                    prazo: isoDate(g.deadline),
                })),
                reservas: savings.map((r) => ({
                    id: r.id,
                    nome: r.name,
                    guardado: money(r.currentAmount),
                    meta: Number(r.targetAmount) > 0 ? money(r.targetAmount) : null,
                    do_casal: r.isCasal,
                })),
            }
        },
    }

    const aClassificar: ReadTool<Record<string, never>> = {
        name: 'a_classificar',
        label: 'Abrindo os lançamentos sem categoria',
        kind: 'read',
        description:
            'Lançamentos que ainda não têm categoria, agrupados por estabelecimento, com a categoria que o app sugere, o motivo e a confiança. Use antes de propor classificações. Confiança alta pode ser proposta direto; média ou baixa, e grupo sem sugestão, pergunte antes.',
        input: z.strictObject({}),
        async run(ctx) {
            const [inbox, categories] = await Promise.all([s.inbox.getInbox(ctx.accountId), s.categories.findAll(ctx.accountId)])
            const categoryName = new Map(categories.map((c) => [c.id, c.name]))
            return {
                total: inbox.total,
                ...(inbox.groups.length > 40 ? { grupos_nao_mostrados: inbox.groups.length - 40 } : {}),
                grupos: inbox.groups.slice(0, 40).map((g) => ({
                    estabelecimento: g.label,
                    quantidade: g.count,
                    total: money(g.totalAmount),
                    sugestao: g.suggestion
                        ? {
                            categoria: categoryName.get(g.suggestion.categoryId) ?? null,
                            motivo: SUGGESTION_REASON[g.suggestion.source],
                            confianca: SUGGESTION_CONFIDENCE[g.suggestion.confidence],
                        }
                        : null,
                    lancamento_ids: g.transactions.map((t) => t.id),
                })),
            }
        },
    }

    return [
        resumoDoMes,
        gastosPorCategoria,
        somarLancamentos,
        buscarLancamentos,
        planoDoMes,
        semanaAtual,
        faturasDosCartoes,
        listarCategorias,
        listarCartoes,
        objetivosEReservas,
        aClassificar,
        ...buildCategoryTools(s),
        ...buildScreenTools(s),
    ]
}
