import { Category } from '@prisma/client'
import { AppError } from '../../errors/AppError'
import { StatsTransaction } from '../../types/usecases/stats.usecase'
import { RuleCandidate, selectRule } from '../../utils/category-rules'
import { normalizedFullText } from '../../utils/generic-terms'
import { normalizeMerchantKey } from '../../utils/merchant-key'
import { normalizeText, TYPE_LABEL } from './format'
import { resolveNamed } from './transaction-query'

// Categoria certa para um lançamento: nome → categoria, regra →
// lançamento.

// Categorias que a conta ativa pode gravar. Na conta do casal a lista traz
// também as dos dois parceiros, que só servem para ler.
function ownCategories(categories: Category[], accountId: string): Category[] {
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

type Classifiable = Pick<StatsTransaction, 'description' | 'originalDescription' | 'amount' | 'type'>

// A regra que valeria para este lançamento (mesma escolha da classificação
// automática: só regra de categoria do mesmo tipo).
export function ruleFor(rules: RuleCandidate[], t: Classifiable, typeOf: Map<string, string>): RuleCandidate | null {
    const text = t.originalDescription || t.description
    return selectRule(rules, normalizeMerchantKey(text), Number(t.amount), (r) => typeOf.get(r.categoryId) === t.type, normalizedFullText(text))
}
