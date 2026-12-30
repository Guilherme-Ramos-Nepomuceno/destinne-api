import { Category } from '@prisma/client'

// Mesma categoria = mesmo nome sem contar maiúscula, minúscula e espaço
// sobrando, no mesmo tipo. Acento diferente é outra categoria.
export function categoryNameKey(name: string): string {
    return name.trim().replace(/\s+/g, ' ').toLocaleLowerCase('pt-BR')
}

export function findSameCategory<T extends Pick<Category, 'id' | 'name' | 'type'>>(
    categories: T[],
    name: string,
    type: Category['type'],
): T | undefined {
    const key = categoryNameKey(name)
    const same = categories.filter((c) => c.type === type && categoryNameKey(c.name) === key)
    // Conta que já tem repetidas: a de grafia idêntica primeiro.
    return same.find((c) => c.name === name) ?? same[0]
}

// Duas categorias só podem virar uma quando contam do mesmo jeito nos totais:
// juntar "Transferência" (fora dos totais) com uma homônima comum mudaria o
// gasto de meses passados.
export function canMergeCategories(
    a: Pick<Category, 'type' | 'excludedFromTotals' | 'isRefund'>,
    b: Pick<Category, 'type' | 'excludedFromTotals' | 'isRefund'>,
): boolean {
    return a.type === b.type && !!a.excludedFromTotals === !!b.excludedFromTotals && !!a.isRefund === !!b.isRefund
}

export interface DuplicateCategories {
    // Mais usada primeiro: é a que fica.
    categories: Array<{ id: string; name: string; transactionCount: number }>
}

export function findDuplicateCategories(categories: Category[], countById: Map<string, number>): DuplicateCategories[] {
    const groups = new Map<string, Category[]>()
    for (const c of categories) {
        const key = [c.type, !!c.excludedFromTotals, !!c.isRefund, categoryNameKey(c.name)].join('|')
        groups.set(key, [...(groups.get(key) ?? []), c])
    }
    const count = (c: Category) => countById.get(c.id) ?? 0
    return Array.from(groups.values())
        .filter((list) => list.length > 1)
        .map((list) => ({
            categories: list
                .sort((a, b) => count(b) - count(a) || a.createdAt.getTime() - b.createdAt.getTime())
                .map((c) => ({ id: c.id, name: c.name, transactionCount: count(c) })),
        }))
}

// Listas em JSON que guardam valor por categoria (metas antigas, retrato do
// plano confirmado): troca o id e soma quando a de destino já está na lista.
export function mergeCategoryAmounts(list: unknown, fromId: string, toId: string, field: string): unknown[] | null {
    if (!Array.isArray(list) || !list.some((i) => i?.categoryId === fromId)) return null
    const from = list.filter((i) => i?.categoryId === fromId)
    const amount = from.reduce((sum, i) => sum + (Number(i[field]) || 0), 0)
    const rest = list.filter((i) => i?.categoryId !== fromId)
    const target = rest.find((i) => i?.categoryId === toId)
    if (!target) return [...rest, { ...from[0], categoryId: toId, [field]: amount }]
    return rest.map((i) => (i === target ? { ...i, [field]: Math.round(((Number(i[field]) || 0) + amount) * 100) / 100 } : i))
}
