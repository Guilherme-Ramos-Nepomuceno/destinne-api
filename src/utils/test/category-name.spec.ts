import { describe, expect, it } from 'vitest'
import { Category } from '@prisma/client'
import { canMergeCategories, categoryNameKey, findDuplicateCategories, findSameCategory, mergeCategoryAmounts } from '../category-name'

const cat = (id: string, name: string, extra: Partial<Category> = {}) =>
    ({ id, name, type: 'EXPENSE', excludedFromTotals: false, isRefund: false, createdAt: new Date(2026, 0, 1), ...extra }) as Category

describe('nome de categoria repetido', () => {
    it('ignora maiúscula, minúscula e espaço sobrando; acento continua valendo', () => {
        expect(categoryNameKey('  MERCADO  do   Mês ')).toBe(categoryNameKey('Mercado do mês'))
        expect(categoryNameKey('Saúde')).not.toBe(categoryNameKey('Saude'))
    })

    it('não mistura receita e despesa, e prefere a grafia idêntica', () => {
        const list = [cat('a', 'mercado'), cat('b', 'Mercado'), cat('c', 'Extra', { type: 'INCOME' })]
        expect(findSameCategory(list, 'Mercado', 'EXPENSE')?.id).toBe('b')
        expect(findSameCategory(list, 'MERCADO', 'EXPENSE')?.id).toBe('a')
        expect(findSameCategory(list, 'extra', 'EXPENSE')).toBeUndefined()
    })

    it('lista as repetidas com a mais usada primeiro e deixa de fora as que contam diferente', () => {
        const list = [
            cat('a', 'mercado'), cat('b', 'Mercado'), cat('c', 'Lazer'),
            cat('t1', 'Transferência', { excludedFromTotals: true }), cat('t2', 'transferência'),
        ]
        expect(findDuplicateCategories(list, new Map([['a', 2], ['b', 9]]))).toEqual([
            { categories: [{ id: 'b', name: 'Mercado', transactionCount: 9 }, { id: 'a', name: 'mercado', transactionCount: 2 }] },
        ])
        expect(canMergeCategories(list[3], list[4])).toBe(false)
    })

    it('soma o valor nas listas em JSON', () => {
        const list = [{ categoryId: 'a', plannedVariable: 100.1 }, { categoryId: 'b', plannedVariable: 50.2 }]
        expect(mergeCategoryAmounts(list, 'a', 'b', 'plannedVariable')).toEqual([{ categoryId: 'b', plannedVariable: 150.3 }])
        expect(mergeCategoryAmounts(list, 'a', 'z', 'plannedVariable')).toEqual([list[1], { categoryId: 'z', plannedVariable: 100.1 }])
        expect(mergeCategoryAmounts(list, 'x', 'b', 'plannedVariable')).toBeNull()
        expect(mergeCategoryAmounts(null, 'a', 'b', 'plannedVariable')).toBeNull()
    })
})
