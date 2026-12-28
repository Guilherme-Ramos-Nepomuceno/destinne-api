import { z } from 'zod'
import { AppError } from '../../errors/AppError'
import { StatsTransaction } from '../../types/usecases/stats.usecase'
import { asSpending, effectiveType, isExcludedFromTotals } from '../../utils/expense-classification'
import { getPeriodKeyForDate } from '../../utils/plan-period'
import { ToolContext } from '../types'
import { isoDate, money, monthKey, normalizeText, rangeInput, RangeInput, weekOf } from './format'

// Filtros e somas de lançamentos usados por somar_lancamentos e
// buscar_lancamentos. As somas seguem as telas (utils/expense-classification):
// cancelado não conta, transferência e pagamento de fatura ficam fora, e
// estorno desconta da despesa.

export const queryInput = {
    ...rangeInput,
    tipo: z.enum(['receita', 'despesa']).optional(),
    status: z.enum(['pago', 'pendente']).optional().describe('Só use se a pessoa pedir. Compra no crédito fica pendente até a fatura ser paga.'),
    categoria: z.string().min(1).max(80).optional().describe('Nome (ou id) de uma categoria da conta, ou "sem categoria".'),
    cartao: z.string().min(1).max(80).optional().describe('Nome (ou id) de um cartão ou conta.'),
    texto: z.string().min(2).max(80).optional().describe('Trecho da descrição (loja, pessoa), sem diferenciar acento ou maiúscula.'),
}

export interface QueryInput extends RangeInput {
    tipo?: 'receita' | 'despesa'
    status?: 'pago' | 'pendente'
    categoria?: string
    cartao?: string
    texto?: string
}

interface Named {
    id: string
    name: string
    // Desempata nomes iguais na lista de opções.
    hint?: string
}

// Nome escrito pelo modelo → item da conta. Igual vale mais que parecido;
// dúvida vira erro com as opções, para ele escolher em vez de somar errado.
export function resolveNamed(kind: string, value: string, options: Named[]): Named {
    const byId = options.find((o) => o.id === value)
    if (byId) return byId
    const needle = normalizeText(value)
    const exact = options.filter((o) => normalizeText(o.name) === needle)
    const found = exact.length > 0 ? exact : options.filter((o) => normalizeText(o.name).includes(needle))
    if (found.length === 1) return found[0]
    const list = (found.length > 1 ? found : options).slice(0, 60).map((o) => (found.length > 1 ? `${o.name} (${o.hint ? `${o.hint}, ` : ''}id ${o.id})` : o.name))
    throw new AppError(`${found.length > 1 ? `Mais de um resultado para ${kind} "${value}"` : `Não achei ${kind} "${value}"`}. Opções: ${list.join(', ')}.`)
}

export interface QueryRow {
    raw: StatsTransaction
    // Visão para somar: estorno é despesa negativa na categoria da compra.
    spending: StatsTransaction
    type: 'INCOME' | 'EXPENSE'
    amount: number
    excluded: boolean
}

export function filterRows(
    transactions: StatsTransaction[],
    input: QueryInput,
    lists: { categories: Named[]; cards: Named[] },
): QueryRow[] {
    const noCategory = input.categoria !== undefined && normalizeText(input.categoria) === 'sem categoria'
    const category = input.categoria !== undefined && !noCategory ? resolveNamed('a categoria', input.categoria, lists.categories) : null
    const card = input.cartao !== undefined ? resolveNamed('o cartão', input.cartao, lists.cards) : null
    const needle = input.texto ? normalizeText(input.texto) : null

    // Na conta do casal, a categoria do parceiro tem outro id e o mesmo nome.
    const inCategory = (t: StatsTransaction) =>
        t.categoryId === category!.id || (!!t.category && normalizeText(t.category.name) === normalizeText(category!.name))

    return transactions
        .filter((t) => t.status !== 'CANCELLED')
        .map((raw): QueryRow => {
            const spending = asSpending(raw as any) as StatsTransaction
            return { raw, spending, type: effectiveType(spending), amount: Number(spending.amount), excluded: isExcludedFromTotals(spending) }
        })
        .filter((row) => {
            if (input.tipo && row.type !== (input.tipo === 'receita' ? 'INCOME' : 'EXPENSE')) return false
            if (input.status && row.raw.status !== (input.status === 'pago' ? 'PAID' : 'PENDING')) return false
            if (noCategory && row.raw.categoryId) return false
            if (category && !inCategory(row.spending) && !inCategory(row.raw)) return false
            if (card && row.raw.cardId !== card.id) return false
            if (needle && !normalizeText(`${row.raw.description} ${row.raw.originalDescription ?? ''}`).includes(needle)) return false
            return true
        })
}

function sum(rows: QueryRow[]): number {
    return rows.reduce((acc, row) => acc + row.amount, 0)
}

export function totals(rows: QueryRow[]) {
    const counted = rows.filter((row) => !row.excluded)
    const excluded = rows.filter((row) => row.excluded)
    const side = (type: 'INCOME' | 'EXPENSE') => {
        const own = counted.filter((row) => row.type === type)
        const pending = own.filter((row) => row.raw.status === 'PENDING')
        return { total: money(sum(own)), pago: money(sum(own) - sum(pending)), pendente: money(sum(pending)), quantidade: own.length }
    }
    return {
        despesas: side('EXPENSE'),
        receitas: side('INCOME'),
        ...(excluded.length > 0
            ? { fora_da_soma: { quantidade: excluded.length, total: money(sum(excluded)), motivo: 'transferência entre contas ou pagamento de fatura' } }
            : {}),
    }
}

export const GROUPINGS = ['categoria', 'cartao', 'dia', 'semana', 'mes', 'descricao'] as const
export type Grouping = (typeof GROUPINGS)[number]
const MAX_GROUPS = 40

function groupKey(ctx: ToolContext, row: QueryRow, by: Grouping): string {
    const date = new Date(row.raw.date)
    switch (by) {
        case 'categoria':
            return row.spending.category?.name ?? 'Sem categoria'
        case 'cartao':
            return row.raw.card?.name ?? 'Sem cartão'
        case 'dia':
            return isoDate(date)!
        case 'semana': {
            const week = weekOf(ctx, date)
            return `${isoDate(week.start)} a ${isoDate(week.end)}`
        }
        case 'mes':
            return monthKey(getPeriodKeyForDate(date, ctx.monthStartDay))
        case 'descricao':
            return row.raw.description.trim()
    }
}

// Datas em ordem; o resto, do maior gasto para o menor. O que passa do teto
// vira uma linha só, para os grupos sempre fecharem com o total.
export function groupRows(ctx: ToolContext, rows: QueryRow[], by: Grouping) {
    const groups = new Map<string, QueryRow[]>()
    for (const row of rows) {
        if (row.excluded) continue
        const key = groupKey(ctx, row, by)
        groups.set(key, [...(groups.get(key) ?? []), row])
    }
    const view = (name: string, list: QueryRow[]) => ({
        [by]: name,
        despesas: money(sum(list.filter((r) => r.type === 'EXPENSE'))),
        receitas: money(sum(list.filter((r) => r.type === 'INCOME'))),
        quantidade: list.length,
    })
    const entries = [...groups.entries()]
    if (by === 'dia' || by === 'semana' || by === 'mes') entries.sort(([a], [b]) => a.localeCompare(b))
    else entries.sort(([, a], [, b]) => Math.abs(sum(b)) - Math.abs(sum(a)))

    const shown = entries.slice(0, MAX_GROUPS).map(([name, list]) => view(name, list))
    const rest = entries.slice(MAX_GROUPS)
    return rest.length > 0 ? [...shown, view(`Outros (${rest.length})`, rest.flatMap(([, list]) => list))] : shown
}
