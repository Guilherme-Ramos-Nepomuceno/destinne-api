import { z } from 'zod'
import { AppError } from '../../errors/AppError'
import { addDays, daysInclusive, endOfDay, getPeriodKeyForDate, getPlanPeriod, nextMonth, parseISODate, previousMonth, todayInSaoPaulo } from '../../utils/plan-period'
import { findWeek, listPeriodWeeks, WeekBounds } from '../../utils/week-calculator'
import { ToolContext } from '../types'

// Helpers das tools: entrada de período, números e rótulos em português.

export const periodInput = {
    ano: z.number().int().min(2000).max(2100).optional().describe('Ano (ex: 2026). Sem ele, o mês financeiro atual.'),
    mes: z.number().int().min(1).max(12).optional().describe('Mês de 1 a 12. Sem ele, o mês financeiro atual. Sem o ano, vale a vez mais próxima desse mês (em janeiro, 12 é o dezembro passado).'),
}

export function resolvePeriod(ctx: ToolContext, input: { ano?: number; mes?: number }): { year: number; month: number } {
    if (input.ano && input.mes) return { year: input.ano, month: input.mes }
    if (input.mes) {
        // Em dezembro, "janeiro" é o que vem.
        const next = nextMonth(ctx.currentPeriod.year, ctx.currentPeriod.month)
        if (input.mes === next.month) return next
        // Mais de um mês à frente: a pessoa fala do ano passado.
        const thisYear = { year: ctx.currentPeriod.year, month: input.mes }
        return isFuturePeriod(ctx, thisYear) ? { year: thisYear.year - 1, month: input.mes } : thisYear
    }
    if (input.ano) throw new AppError('Informe também o mês (ou use data_inicio e data_fim, quando a ferramenta aceitar).')
    return ctx.currentPeriod
}

// --- Recorte de datas ---
//
// A IA escolhe o período pelo nome e o servidor calcula as datas: contar dias
// e somar é o que ela mais erra. Um jeito só por chamada; misturar dá erro, e
// o modelo corrige.

export const NAMED_RANGES = ['hoje', 'ontem', 'esta_semana', 'semana_passada', 'ultimos_7_dias', 'ultimos_30_dias', 'este_mes', 'mes_passado', 'este_ano'] as const

export const rangeInput = {
    periodo: z
        .enum(NAMED_RANGES)
        .optional()
        .describe('Período pelo nome; o servidor calcula as datas. Prefira este sempre que servir. Não combine com data_inicio/data_fim nem com ano/mes.'),
    data_inicio: z.string().optional().describe('Primeiro dia, AAAA-MM-DD, para um intervalo exato ("de 3 a 9 de dezembro"). Use com data_fim.'),
    data_fim: z.string().optional().describe('Último dia, incluído, AAAA-MM-DD. Sem ele, vai até hoje.'),
    ano: periodInput.ano,
    mes: periodInput.mes.describe('Mês de 1 a 12, para um mês específico ("em outubro"). Sem o ano, vale a vez mais próxima desse mês.'),
    quantidade_de_meses: z.number().int().min(1).max(12).optional().describe('Quantos meses olhar, terminando em ano/mes (ou no atual). 3 = este mês e os 2 anteriores.'),
}

export interface RangeInput {
    periodo?: (typeof NAMED_RANGES)[number]
    data_inicio?: string
    data_fim?: string
    ano?: number
    mes?: number
    quantidade_de_meses?: number
}

export interface DateRange {
    start: Date
    // Inclusivo (23:59:59.999).
    end: Date
}

const MAX_RANGE_DAYS = 731

// A semana do app: começa no dia escolhido pela pessoa e não atravessa o mês
// financeiro (mesma conta da tela Semana).
export function weekOf(ctx: ToolContext, date: Date): WeekBounds {
    const { year, month } = getPeriodKeyForDate(date, ctx.monthStartDay)
    return findWeek(listPeriodWeeks(getPlanPeriod(year, month, ctx.monthStartDay), ctx.firstDayOfWeek), date)
}

function parseDay(value: string, field: string): Date {
    const date = parseISODate(value)
    if (!date) throw new AppError(`${field} inválida: use AAAA-MM-DD com um dia que existe.`)
    return date
}

export function resolveRange(ctx: ToolContext, input: RangeInput): DateRange {
    const byDates = input.data_inicio !== undefined || input.data_fim !== undefined
    const byMonth = input.ano !== undefined || input.mes !== undefined || input.quantidade_de_meses !== undefined
    if ([input.periodo !== undefined, byDates, byMonth].filter(Boolean).length > 1) {
        throw new AppError('Escolha um jeito só de dizer o período: `periodo`, ou `data_inicio`/`data_fim`, ou `ano`/`mes`/`quantidade_de_meses`.')
    }

    const today = todayInSaoPaulo(ctx.now)
    if (byDates) {
        if (!input.data_inicio) throw new AppError('Falta data_inicio.')
        const start = parseDay(input.data_inicio, 'data_inicio')
        const end = input.data_fim ? parseDay(input.data_fim, 'data_fim') : today
        if (start.getTime() > end.getTime()) throw new AppError('data_inicio vem depois de data_fim.')
        if (daysInclusive(start, end) > MAX_RANGE_DAYS) throw new AppError('Intervalo grande demais: no máximo 2 anos por consulta.')
        return { start, end: endOfDay(end) }
    }
    if (byMonth) {
        const last = resolvePeriod(ctx, input)
        const months = monthsEndingAt(last.year, last.month, input.quantidade_de_meses ?? 1)
        return monthsRange(ctx, months[0], last)
    }

    switch (input.periodo ?? 'este_mes') {
        case 'hoje':
            return { start: today, end: endOfDay(today) }
        case 'ontem':
            return { start: addDays(today, -1), end: endOfDay(addDays(today, -1)) }
        case 'esta_semana': {
            const week = weekOf(ctx, today)
            return { start: week.start, end: endOfDay(week.end) }
        }
        case 'semana_passada': {
            const week = weekOf(ctx, addDays(weekOf(ctx, today).start, -1))
            return { start: week.start, end: endOfDay(week.end) }
        }
        case 'ultimos_7_dias':
            return { start: addDays(today, -6), end: endOfDay(today) }
        case 'ultimos_30_dias':
            return { start: addDays(today, -29), end: endOfDay(today) }
        case 'mes_passado': {
            const previous = previousMonth(ctx.currentPeriod.year, ctx.currentPeriod.month)
            return monthsRange(ctx, previous, previous)
        }
        case 'este_ano':
            return monthsRange(ctx, { year: ctx.currentPeriod.year, month: 1 }, ctx.currentPeriod)
        default:
            return monthsRange(ctx, ctx.currentPeriod, ctx.currentPeriod)
    }
}

function monthsRange(ctx: ToolContext, first: { year: number; month: number }, last: { year: number; month: number }): DateRange {
    return {
        start: getPlanPeriod(first.year, first.month, ctx.monthStartDay).start,
        end: getPlanPeriod(last.year, last.month, ctx.monthStartDay).end,
    }
}

// O recorte usado volta em todo resultado, para o modelo dizer as datas certas.
export function rangeView(ctx: ToolContext, range: DateRange) {
    return {
        de: isoDate(range.start),
        ate: isoDate(range.end),
        dias: daysInclusive(range.start, range.end),
        ainda_em_andamento: range.end.getTime() > endOfDay(todayInSaoPaulo(ctx.now)).getTime(),
    }
}

// Os N meses que terminam em (year, month), do mais antigo ao mais novo.
export function monthsEndingAt(year: number, month: number, count: number): Array<{ year: number; month: number }> {
    const months: Array<{ year: number; month: number }> = []
    let cursor = { year, month }
    for (let i = 0; i < count; i++) {
        months.unshift(cursor)
        cursor = previousMonth(cursor.year, cursor.month)
    }
    return months
}

export function monthKey(period: { year: number; month: number }): string {
    return `${period.year}-${String(period.month).padStart(2, '0')}`
}

export function isFuturePeriod(ctx: ToolContext, period: { year: number; month: number }): boolean {
    const next = nextMonth(ctx.currentPeriod.year, ctx.currentPeriod.month)
    return period.year > next.year || (period.year === next.year && period.month > next.month)
}

export function money(value: unknown): number {
    const n = Number(value ?? 0)
    return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0
}

export function isoDate(value: Date | string | null | undefined): string | null {
    if (!value) return null
    if (typeof value === 'string') return value.slice(0, 10)
    const y = value.getFullYear()
    const m = String(value.getMonth() + 1).padStart(2, '0')
    const d = String(value.getDate()).padStart(2, '0')
    return `${y}-${m}-${d}`
}

export const TYPE_LABEL = { INCOME: 'receita', EXPENSE: 'despesa' } as const
export const STATUS_LABEL = { PAID: 'pago', PENDING: 'pendente', CANCELLED: 'cancelado' } as const

export function typeFromLabel(label: 'receita' | 'despesa'): 'INCOME' | 'EXPENSE' {
    return label === 'receita' ? 'INCOME' : 'EXPENSE'
}

// Busca por texto sem acento e sem caixa ("Padaria" acha "PADARIA SÃO JOÃO").
export function normalizeText(value: string): string {
    return value
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .trim()
}
