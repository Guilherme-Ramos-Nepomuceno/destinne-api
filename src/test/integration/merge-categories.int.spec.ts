import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../../config/prisma'
import { CategoryRepository } from '../../repositories/category.repository'
import { UserRepository } from '../../repositories/user.repository'
import { createUser } from './account-fixture'

afterAll(async () => {
    await prisma.$disconnect()
})

describe('juntar categorias repetidas (banco real)', () => {
    it('move tudo para a que fica, soma o plano e apaga a outra', async () => {
        const user = await createUser(prisma)
        const userId = user.id
        const base = { userId, color: '#111', type: 'EXPENSE' as const }
        const keep = await prisma.category.create({ data: { ...base, name: 'Mercado' } })
        const gone = await prisma.category.create({ data: { ...base, name: 'mercado' } })

        const tx = { userId, amount: 10, date: new Date('2026-11-10') }
        await prisma.transaction.create({ data: { ...tx, description: 'compra', type: 'EXPENSE', categoryId: gone.id } })
        await prisma.transaction.create({ data: { ...tx, description: 'estorno', type: 'INCOME', refundCategoryId: gone.id } })
        await prisma.wish.create({ data: { userId, year: 2026, month: 11, name: 'x', estimatedAmount: 1, priority: 0, categoryId: gone.id } })
        await prisma.pluggyCategoryMap.create({ data: { userId, pluggyCategory: 'Groceries', categoryId: gone.id } })
        await prisma.categoryRule.createMany({
            data: [
                { userId, merchantKey: 'extra', categoryId: keep.id },
                { userId, merchantKey: 'extra', categoryId: gone.id },
                { userId, merchantKey: 'extra', categoryId: gone.id, maxAmount: 50 },
            ],
        })
        await prisma.setting.create({ data: { userId, categoryGoals: [{ categoryId: gone.id, percentage: 10 }] } })
        // Novembro tem as duas; dezembro só a que sai.
        const november = await prisma.monthPlan.create({
            data: {
                userId, year: 2026, month: 11, periodStart: new Date('2026-11-01'), periodEnd: new Date('2026-11-30'),
                originalSnapshot: { budgetAmount: 1000, categories: [{ categoryId: keep.id, plannedVariable: 100 }, { categoryId: gone.id, plannedVariable: 40 }] },
                categories: { create: [{ categoryId: keep.id, plannedVariable: 100 }, { categoryId: gone.id, plannedVariable: 40, originalPlannedVariable: 30 }] },
            },
        })
        const december = await prisma.monthPlan.create({
            data: { userId, year: 2026, month: 12, periodStart: new Date('2026-12-01'), periodEnd: new Date('2026-12-31'), categories: { create: [{ categoryId: gone.id, plannedVariable: 70 }] } },
        })

        await new CategoryRepository().merge(userId, gone.id, keep.id)

        expect(await prisma.category.findUnique({ where: { id: gone.id } })).toBeNull()
        expect(await prisma.transaction.count({ where: { userId, categoryId: keep.id } })).toBe(1)
        expect(await prisma.transaction.count({ where: { userId, refundCategoryId: keep.id } })).toBe(1)
        expect(await prisma.wish.count({ where: { userId, categoryId: keep.id } })).toBe(1)
        expect(await prisma.pluggyCategoryMap.count({ where: { userId, categoryId: keep.id } })).toBe(1)
        expect(await prisma.categoryRule.count({ where: { userId, categoryId: keep.id } })).toBe(2)
        expect((await prisma.setting.findUnique({ where: { userId } }))?.categoryGoals).toEqual([{ categoryId: keep.id, percentage: 10 }])

        const rows = await prisma.monthPlanCategory.findMany({ where: { planId: { in: [november.id, december.id] } } })
        expect(rows.map((r) => [r.planId, r.categoryId, Number(r.plannedVariable), r.originalPlannedVariable && Number(r.originalPlannedVariable)]).sort()).toEqual(
            [[november.id, keep.id, 140, 30], [december.id, keep.id, 70, null]].sort(),
        )
        expect((await prisma.monthPlan.findUnique({ where: { id: november.id } }))?.originalSnapshot).toEqual({
            budgetAmount: 1000, categories: [{ categoryId: keep.id, plannedVariable: 140 }],
        })

        await new UserRepository().deleteAccount(userId)
    })
})
