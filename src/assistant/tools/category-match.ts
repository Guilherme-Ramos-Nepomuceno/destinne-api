import { Category } from '@prisma/client'
import { AppError } from '../../errors/AppError'
import { CategoryRuleDTO } from '../../types/usecases/category-rule.usecase'
import { StatsTransaction } from '../../types/usecases/stats.usecase'
import { RuleCandidate, selectRule } from '../../utils/category-rules'
import { isExcludedFromTotals } from '../../utils/expense-classification'
import { identifyingNames, normalizedFullText } from '../../utils/generic-terms'
import { normalizeMerchantKey } from '../../utils/merchant-key'
import { money, normalizeText, TYPE_LABEL } from './format'
import { resolveNamed } from './transaction-query'

// Categoria certa para um lançamento: nome → categoria, regra → lançamento e a
// conferência do que já foi classificado.

// Categorias que a conta ativa pode gravar. Na conta do casal a lista traz
// também as dos dois parceiros, que só servem para ler.
export function ownCategories(categories: Category[], accountId: string): Category[] {
    return categories.filter((c) => c.userId === undefined || c.userId === accountId)
}

// Uma por nome, a da própria conta primeiro: "Mercado" existe nas três contas
// de um casal e, para somar, é uma categoria só.
function categoriesForReading(categories: Category[], accountId: string): Category[] {
    const own = new Set(ownCategories(categories, accountId))
    const rank = (c: Category) => (own.has(c) ? 0 : 2) + (c.type === 'EXPENSE' ? 0 : 1)
    const byName = new Map<string, Category>()
    for (const c of [...categories].sort((a, b) => rank(a) - rank(b))) {
        const key = normalizeText(c.name)
        if (!byName.has(key)) byName.set(key, c)
    }
    return [...byName.values()]
}

// Lista para `resolveNamed` achar uma categoria na leitura. O id de uma
// categoria do parceiro também vale.
export function readableOptions(categories: Category[], accountId: string, value: string): Category[] {
    const byId = categories.find((c) => c.id === value)
    return byId ? [byId] : categoriesForReading(categories, accountId)
}

// Nome (ou id) → categoria da conta, do tipo do lançamento.
export function resolveOwnCategory(categories: Category[], accountId: string, value: string, type?: 'INCOME' | 'EXPENSE'): Category {
    const own = ownCategories(categories, accountId)
    const candidates = type ? own.filter((c) => c.type === type) : own
    const otherType = type
        ? own.find((c) => c.type !== type && (c.id === value || normalizeText(c.name) === normalizeText(value)))
        : undefined
    if (otherType && !candidates.some((c) => normalizeText(c.name) === normalizeText(value))) {
        throw new AppError(`A categoria ${otherType.name} é de ${TYPE_LABEL[otherType.type]}, e o lançamento é de ${TYPE_LABEL[type!]}. Escolha outra.`)
    }
    const found = resolveNamed('a categoria', value, candidates.map((c) => ({ id: c.id, name: c.name, hint: TYPE_LABEL[c.type] })))
    return candidates.find((c) => c.id === found.id)!
}

export function toRuleCandidate(rule: CategoryRuleDTO): RuleCandidate {
    return { ...rule, createdAt: new Date(rule.createdAt) }
}

type Classifiable = Pick<StatsTransaction, 'description' | 'originalDescription' | 'amount' | 'type'>

// A regra que valeria para este lançamento (mesma escolha da classificação
// automática: só regra de categoria do mesmo tipo).
export function ruleFor(rules: RuleCandidate[], t: Classifiable, typeOf: Map<string, string>): RuleCandidate | null {
    const text = t.originalDescription || t.description
    return selectRule(rules, normalizeMerchantKey(text), Number(t.amount), (r) => typeOf.get(r.categoryId) === t.type, normalizedFullText(text))
}

// --- Conferência ---

// Costume = pelo menos 3 vezes na mesma categoria e 3 em cada 4 do total.
const HABIT_MIN = 3
const HABIT_SHARE = 0.75

export interface CategoryDoubt {
    transaction: StatsTransaction
    expected: { id: string; name: string }
    reason: string
}

export interface CategoryReview {
    checked: number
    doubts: CategoryDoubt[]
    // Mesma loja dividida entre categorias, sem uma que domine.
    split: Array<{ name: string; counts: Array<{ category: string; count: number }> }>
}

// Compara o que está em `isInPeriod` com as regras e com o costume da pessoa
// em `transactions` (que vai mais longe no passado). Só aponta; não decide.
export function reviewCategories(input: {
    transactions: StatsTransaction[]
    isInPeriod: (t: StatsTransaction) => boolean
    rules: CategoryRuleDTO[]
    categories: Category[]
    genericTerms: string[]
}): CategoryReview {
    const typeOf = new Map<string, string>(input.categories.map((c) => [c.id, c.type]))
    const nameOf = new Map(input.categories.map((c) => [c.id, c.name]))
    const rules = input.rules.map(toRuleCandidate)
    // Transferência, fatura e estorno têm categoria própria do app: não há o que conferir.
    const relevant = input.transactions.filter(
        (t) => t.status !== 'CANCELLED' && t.categoryId && nameOf.has(t.categoryId) && !t.category?.isRefund && !isExcludedFromTotals(t),
    )

    const groups = new Map<string, { name: string; items: StatsTransaction[] }>()
    const groupOf = new Map<string, string>()
    for (const t of relevant) {
        const name = identifyingNames(t.originalDescription || t.description, null, input.genericTerms)[0]
        if (!name) continue
        const key = `${t.type}|${name}`
        groupOf.set(t.id, key)
        const group = groups.get(key) ?? { name: t.description, items: [] }
        group.items.push(t)
        groups.set(key, group)
    }

    const ranking = new Map(
        [...groups].map(([key, { items }]) => {
            const counts = new Map<string, number>()
            for (const t of items) counts.set(t.categoryId!, (counts.get(t.categoryId!) ?? 0) + 1)
            return [key, [...counts].sort((a, b) => b[1] - a[1])] as const
        }),
    )
    const habitOf = (key: string) => {
        const [top] = ranking.get(key)!
        const total = groups.get(key)!.items.length
        return top[1] >= HABIT_MIN && top[1] / total >= HABIT_SHARE ? { id: top[0], count: top[1], total } : null
    }

    const doubts: CategoryDoubt[] = []
    const splitKeys = new Set<string>()
    const inPeriod = relevant.filter(input.isInPeriod)
    for (const t of inPeriod) {
        const rule = ruleFor(rules, t, typeOf)
        if (rule) {
            if (rule.categoryId !== t.categoryId) {
                doubts.push({ transaction: t, expected: { id: rule.categoryId, name: nameOf.get(rule.categoryId)! }, reason: `a regra "${rule.merchantKey}" diz outra categoria` })
            }
            continue
        }
        const key = groupOf.get(t.id)
        if (!key) continue
        const habit = habitOf(key)
        if (habit && habit.id !== t.categoryId) {
            doubts.push({ transaction: t, expected: { id: habit.id, name: nameOf.get(habit.id)! }, reason: `${habit.count} de ${habit.total} lançamentos dessa loja estão nessa categoria` })
        } else if (!habit && ranking.get(key)!.length > 1) {
            splitKeys.add(key)
        }
    }

    return {
        checked: inPeriod.length,
        doubts: doubts.sort((a, b) => Math.abs(money(b.transaction.amount)) - Math.abs(money(a.transaction.amount))),
        split: [...splitKeys].map((key) => ({
            name: groups.get(key)!.name,
            counts: ranking.get(key)!.map(([id, count]) => ({ category: nameOf.get(id)!, count })),
        })),
    }
}
