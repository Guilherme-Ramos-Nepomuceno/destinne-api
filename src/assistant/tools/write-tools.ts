import { z } from 'zod'
import { AppError } from '../../errors/AppError'
import { ITransactionUseCase } from '../../types/usecases/transaction.usecase'
import { ICategoryUseCase } from '../../types/usecases/category.usecase'
import { ICardUseCase } from '../../types/usecases/card.usecase'
import { IGoalUseCase } from '../../types/usecases/goal.usecase'
import { IInboxUseCase } from '../../types/usecases/inbox.usecase'
import { ICategoryRuleUseCase } from '../../types/usecases/category-rule.usecase'
import { IStatsUseCase, StatsTransaction } from '../../types/usecases/stats.usecase'
import { normalizeMerchantKey } from '../../utils/merchant-key'
import { stripGenericTerms } from '../../utils/generic-terms'
import { addDays, endOfDay, todayInSaoPaulo } from '../../utils/plan-period'
import { WriteTool } from '../types'
import { resolveOwnCategory, ruleFor } from './category-match'
import { money, typeFromLabel } from './format'
import { resolveNamed } from './transaction-query'

// Tools que mudam dados. `prepare` confere na conta ativa (categoria, cartão e
// lançamentos precisam ser dela) e escreve o resumo; `apply` chama o mesmo
// service da tela, com o payload já conferido.

export interface WriteToolServices {
    transactions: Pick<ITransactionUseCase, 'create' | 'findById'>
    categories: Pick<ICategoryUseCase, 'findAll'>
    cards: Pick<ICardUseCase, 'findAll'>
    goals: Pick<IGoalUseCase, 'create'>
    inbox: Pick<IInboxUseCase, 'categorize'>
    rules: Pick<ICategoryRuleUseCase, 'create' | 'update' | 'list' | 'getGenericTerms'>
    stats: Pick<IStatsUseCase, 'getTransactionsBetween'>
}

const MAX_BATCH = 100
// Quanto do passado olhar para mostrar o que uma regra pegaria.
const RULE_PREVIEW_DAYS = 90

// "Padaria (3), Feira e mais 2": a pessoa precisa ver o que está confirmando.
function listNames(names: string[], max = 4): string {
    const counts = new Map<string, number>()
    for (const name of names) counts.set(name.trim(), (counts.get(name.trim()) ?? 0) + 1)
    const entries = [...counts].sort((a, b) => b[1] - a[1])
    const shown = entries.slice(0, max).map(([name, count]) => (count > 1 ? `${name} (${count})` : name))
    return `${shown.join(', ')}${entries.length > max ? ` e mais ${entries.length - max}` : ''}`
}

function brl(value: number): string {
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}

function brDate(iso: string): string {
    const [y, m, d] = iso.split('-')
    return `${d}/${m}/${y}`
}

const isoDateInput = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD')

function parseIsoDate(iso: string): Date {
    const [y, m, d] = iso.split('-').map(Number)
    const date = new Date(y, m - 1, d, 12) // lançamentos ficam ao meio-dia (ver plan-period)
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) throw new AppError('Data inválida', 400)
    return date
}

export function buildWriteTools(s: WriteToolServices): WriteTool[] {
    type CreateInput = {
        descricao: string
        valor: number
        tipo: 'receita' | 'despesa'
        data: string
        categoria?: string
        cartao?: string
        forma_pagamento?: 'credito' | 'debito'
        status?: 'pago' | 'pendente'
    }
    type CreatePayload = {
        description: string
        amount: number
        type: 'INCOME' | 'EXPENSE'
        date: string
        categoryId: string | null
        cardId: string | null
        paymentMethod: 'CREDIT' | 'DEBIT' | null
        status: 'PAID' | 'PENDING'
    }

    const criarLancamento: WriteTool<CreateInput, CreatePayload> = {
        name: 'criar_lancamento',
        label: 'Preparando um lançamento',
        kind: 'write',
        description:
            'Propõe registrar uma receita ou despesa. Não grava na hora: a pessoa confirma no app. Use só quando ela pedir para registrar algo.',
        input: z.strictObject({
            descricao: z.string().trim().min(1).max(120),
            valor: z.number().positive().max(10_000_000).describe('Valor positivo em reais.'),
            tipo: z.enum(['receita', 'despesa']),
            data: isoDateInput.describe('Data do lançamento, AAAA-MM-DD.'),
            categoria: z.string().min(1).max(80).optional().describe('Nome (ou id) de uma categoria do mesmo tipo. Sem ela, vai para "A classificar".'),
            cartao: z.string().min(1).max(80).optional().describe('Nome (ou id) do cartão ou conta.'),
            forma_pagamento: z.enum(['credito', 'debito']).optional().describe('Só com cartão que tem crédito e débito.'),
            status: z.enum(['pago', 'pendente']).optional().describe('Padrão: pago.'),
        }),
        async prepare(ctx, input) {
            parseIsoDate(input.data)
            const type = typeFromLabel(input.tipo)
            const [categories, cards] = await Promise.all([s.categories.findAll(ctx.accountId), s.cards.findAll(ctx.accountId)])

            const category = input.categoria ? resolveOwnCategory(categories, ctx.accountId, input.categoria, type) : null
            const cardId = input.cartao ? resolveNamed('o cartão', input.cartao, cards).id : null
            const card = cardId ? cards.find((c) => c.id === cardId)! : null

            let paymentMethod: 'CREDIT' | 'DEBIT' | null = null
            if (card) {
                if (input.forma_pagamento === 'credito') paymentMethod = 'CREDIT'
                else if (input.forma_pagamento === 'debito') paymentMethod = 'DEBIT'
                else if (card.hasCredit && !card.hasDebit) paymentMethod = 'CREDIT'
                else paymentMethod = 'DEBIT'
                if (paymentMethod === 'CREDIT' && !card.hasCredit) throw new AppError(`${card.name} não tem função crédito`, 400)
            }

            const status = input.status === 'pendente' ? 'PENDING' : 'PAID'
            const payload: CreatePayload = {
                description: input.descricao,
                amount: money(input.valor),
                type,
                date: input.data,
                categoryId: category?.id ?? null,
                cardId: card?.id ?? null,
                paymentMethod,
                status,
            }
            const where = card ? ` no ${card.name}${paymentMethod === 'CREDIT' ? ' (crédito)' : ''}` : ''
            const summary =
                `Registrar ${input.tipo} de ${brl(payload.amount)} "${payload.description}" em ${brDate(input.data)}` +
                `${category ? `, categoria ${category.name}` : ', sem categoria'}${where}${status === 'PENDING' ? ', pendente' : ''}`
            return { summary, payload }
        },
        async apply(ctx, payload) {
            const created = await s.transactions.create(ctx.accountId, {
                description: payload.description,
                amount: payload.amount,
                type: payload.type,
                date: parseIsoDate(payload.date),
                status: payload.status,
                categoryId: payload.categoryId,
                ...(payload.cardId ? { cardId: payload.cardId } : {}),
                ...(payload.paymentMethod ? { paymentMethod: payload.paymentMethod } : {}),
            })
            return { lancamento_id: created.id }
        },
    }

    const classificarLancamentos: WriteTool<
        { lancamento_ids: string[]; categoria: string },
        { transactionIds: string[]; categoryId: string }
    > = {
        name: 'classificar_lancamentos',
        label: 'Preparando a classificação',
        kind: 'write',
        changesExisting: true,
        description:
            'Propõe colocar uma categoria em um ou mais lançamentos, ou trocar a que está errada (ids de a_classificar, conferir_categorias ou buscar_lancamentos). Uma chamada por categoria. A pessoa confirma no app.',
        input: z.strictObject({
            lancamento_ids: z.array(z.string()).min(1).max(MAX_BATCH),
            categoria: z.string().min(1).max(80).describe('Nome (ou id) da categoria, do mesmo tipo (receita ou despesa) dos lançamentos.'),
        }),
        async prepare(ctx, input) {
            const ids = Array.from(new Set(input.lancamento_ids))
            const [categories, transactions] = await Promise.all([
                s.categories.findAll(ctx.accountId),
                Promise.all(ids.map((id) => s.transactions.findById(ctx.accountId, id))),
            ])
            if (transactions.some((t) => t.userId !== ctx.accountId)) {
                throw new AppError('Só dá para classificar lançamentos desta conta. Os do parceiro são classificados na conta dele.', 400)
            }
            const cancelled = transactions.filter((t) => t.status === 'CANCELLED')
            if (cancelled.length > 0) throw new AppError(`Lançamento cancelado não pode ser classificado: ${listNames(cancelled.map((t) => t.description))}.`, 400)
            if (new Set(transactions.map((t) => t.type)).size > 1) {
                const incomes = transactions.filter((t) => t.type === 'INCOME').map((t) => t.description)
                throw new AppError(`Há receitas e despesas juntas; faça uma chamada para cada tipo. Receitas: ${listNames(incomes)}.`, 400)
            }

            const category = resolveOwnCategory(categories, ctx.accountId, input.categoria, transactions[0].type)
            // O que já está certo sai: o resumo mostra só o que vai mudar.
            const changing = transactions.filter((t) => t.categoryId !== category.id)
            if (changing.length === 0) throw new AppError(`Já está tudo em ${category.name}; não há o que mudar.`, 400)

            const total = brl(money(changing.reduce((sum, t) => sum + Number(t.amount), 0)))
            const swapped = changing.filter((t) => t.categoryId)
            const from = listNames(swapped.map((t) => t.category?.name ?? 'outra categoria'))
            const what =
                changing.length === 1
                    ? `Classificar "${changing[0].description}" (${total}) como ${category.name}`
                    : `Classificar ${changing.length} lançamentos (${total}) como ${category.name}: ${listNames(changing.map((t) => t.description))}`
            const notes = [
                swapped.length === 0 ? '' : changing.length === 1 ? `Hoje está em ${from}` : `Trocam de categoria: ${from}`,
                category.excludedFromTotals ? 'Essa categoria não conta nos totais do mês' : '',
            ].filter(Boolean)
            return { summary: [what, ...notes].join('. '), payload: { transactionIds: changing.map((t) => t.id), categoryId: category.id } }
        },
        async apply(ctx, payload) {
            const result = await s.inbox.categorize(ctx.accountId, payload.transactionIds, payload.categoryId)
            const suggestion = result.ruleSuggestion
            if (!suggestion) return { classificados: result.updated }
            const category = (await s.categories.findAll(ctx.accountId)).find((c) => c.id === suggestion.categoryId)
            return {
                classificados: result.updated,
                ...(category ? { regra_sugerida: `sempre colocar "${suggestion.label}" em ${category.name}` } : {}),
                ...(category && suggestion.fromInstallments ? { antes_da_regra: 'veio de compra parcelada: pergunte se é assinatura; se for só uma compra, não crie a regra' } : {}),
            }
        },
    }

    const criarRegra: WriteTool<{ texto: string; categoria: string }, { description: string; categoryId: string; ruleId?: string }> = {
        name: 'criar_regra_de_categoria',
        label: 'Preparando uma regra',
        kind: 'write',
        changesExisting: true,
        description:
            'Propõe a regra "sempre colocar lançamentos desta loja ou pessoa nesta categoria". Se já existe regra para o mesmo nome, propõe trocar a categoria dela. Vale só para os próximos lançamentos: para os que já existem, use também classificar_lancamentos. A pessoa confirma no app.',
        input: z.strictObject({
            texto: z.string().trim().min(3).max(80).describe('Nome da loja ou pessoa como aparece nos lançamentos, sem "pix", "ted" ou "compra".'),
            categoria: z.string().min(1).max(80).describe('Nome (ou id) da categoria.'),
        }),
        async prepare(ctx, input) {
            const today = todayInSaoPaulo(ctx.now)
            const [categories, rules, terms, recent] = await Promise.all([
                s.categories.findAll(ctx.accountId),
                s.rules.list(ctx.accountId),
                s.rules.getGenericTerms(ctx.accountId),
                s.stats.getTransactionsBetween(ctx.accountId, addDays(today, -RULE_PREVIEW_DAYS), endOfDay(today)),
            ])
            const category = resolveOwnCategory(categories, ctx.accountId, input.categoria)
            const merchantKey = normalizeMerchantKey(input.texto)
            if (!merchantKey || !stripGenericTerms(merchantKey, terms.terms)) {
                throw new AppError(`"${input.texto}" é genérico demais e pegaria lançamentos de todo mundo. Use o nome da loja ou da pessoa.`, 400)
            }

            const current = rules.find((r) => r.merchantKey === merchantKey && r.minAmount === null && r.maxAmount === null)
            if (current?.categoryId === category.id) throw new AppError(`Já existe a regra que coloca "${merchantKey}" em ${category.name}.`, 400)

            const typeOf = new Map<string, string>(categories.map((c) => [c.id, c.type]))
            const candidate = { id: 'nova', merchantKey, categoryId: category.id, minAmount: null, maxAmount: null, createdAt: ctx.now }
            const reached = recent.filter(
                (t: StatsTransaction) => t.userId === ctx.accountId && t.status !== 'CANCELLED' && ruleFor([candidate], t, typeOf) !== null,
            )
            const reach =
                reached.length > 0
                    ? `Nos últimos 3 meses, pegaria ${reached.length} ${reached.length === 1 ? 'lançamento' : 'lançamentos'}: ${listNames(reached.map((t) => t.description))}`
                    : `Nenhum lançamento dos últimos 3 meses tem esse nome`
            const what = current
                ? `Trocar a regra de "${input.texto}": de ${categories.find((c) => c.id === current.categoryId)?.name ?? 'outra categoria'} para ${category.name}`
                : `Criar a regra: sempre colocar "${input.texto}" em ${category.name}`
            return {
                summary: `${what}. Vale para os próximos. ${reach}`,
                payload: { description: input.texto, categoryId: category.id, ...(current ? { ruleId: current.id } : {}) },
            }
        },
        async apply(ctx, payload) {
            const rule = payload.ruleId
                ? await s.rules.update(ctx.accountId, payload.ruleId, { categoryId: payload.categoryId, source: 'MANUAL' })
                : await s.rules.create(ctx.accountId, { description: payload.description, categoryId: payload.categoryId, source: 'MANUAL' })
            return { regra_id: rule.id }
        },
    }

    const criarObjetivo: WriteTool<
        { nome: string; valor_meta: number; prazo?: string },
        { name: string; targetAmount: number; deadline: string | null }
    > = {
        name: 'criar_objetivo',
        label: 'Preparando um objetivo',
        kind: 'write',
        description: 'Propõe criar um objetivo (ex: viagem, troca de carro) com valor e prazo opcional. A pessoa confirma no app.',
        input: z.strictObject({
            nome: z.string().trim().min(1).max(60),
            valor_meta: z.number().positive().max(100_000_000),
            prazo: isoDateInput.optional().describe('Data alvo, AAAA-MM-DD.'),
        }),
        async prepare(ctx, input) {
            if (input.prazo) {
                const deadline = parseIsoDate(input.prazo)
                if (deadline.getTime() < ctx.now.getTime()) throw new AppError('O prazo precisa ser no futuro', 400)
            }
            const payload = { name: input.nome, targetAmount: money(input.valor_meta), deadline: input.prazo ?? null }
            const summary = `Criar o objetivo "${payload.name}" de ${brl(payload.targetAmount)}${payload.deadline ? ` até ${brDate(payload.deadline)}` : ''}`
            return { summary, payload }
        },
        async apply(ctx, payload) {
            const goal = await s.goals.create(ctx.accountId, {
                name: payload.name,
                targetAmount: payload.targetAmount,
                ...(payload.deadline ? { deadline: parseIsoDate(payload.deadline) } : {}),
            })
            return { objetivo_id: goal.id }
        },
    }

    return [criarLancamento, classificarLancamentos, criarRegra, criarObjetivo]
}
