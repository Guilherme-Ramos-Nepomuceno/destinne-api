import { injectable } from 'tsyringe'
import { prisma } from '../config/prisma'
import { Prisma } from '@prisma/client'
import { mergeCategoryAmounts } from '../utils/category-name'
import { ICategoryRepository } from '../types/protocols/category-repository.protocol'

@injectable()
export class CategoryRepository implements ICategoryRepository {
    async create(data: Prisma.CategoryUncheckedCreateInput) {
        return prisma.category.create({ data })
    }

    async findAll(userId: string) {
        return prisma.category.findMany({
            where: { userId },
            orderBy: { name: 'asc' },
        })
    }

    // Conta do casal: categorias das próprias transações dela, mais as dos dois
    // parceiros — necessário para resolver o categoryId das transações "isCasal"
    // agregadas de cada conta pessoal (elas apontam para categorias pessoais).
    async findAllByUserIds(userIds: string[]) {
        return prisma.category.findMany({
            where: { userId: { in: userIds } },
            orderBy: { name: 'asc' },
        })
    }

    async findById(id: string) {
        return prisma.category.findUnique({ where: { id } })
    }

    async update(id: string, data: Prisma.CategoryUncheckedUpdateInput) {
        return prisma.category.update({ where: { id }, data })
    }

    async delete(id: string) {
        return prisma.category.delete({ where: { id } })
    }

    async hasTransactions(id: string): Promise<boolean> {
        const count = await prisma.transaction.count({ where: { categoryId: id } })
        return count > 0
    }

    async countTransactionsByCategory(userId: string): Promise<Map<string, number>> {
        const rows = await prisma.transaction.groupBy({ by: ['categoryId'], where: { userId, categoryId: { not: null } }, _count: { _all: true } })
        return new Map(rows.map((r) => [r.categoryId!, r._count._all]))
    }

    async merge(userId: string, fromId: string, toId: string): Promise<void> {
        await prisma.$transaction(async (tx) => {
            await tx.transaction.updateMany({ where: { categoryId: fromId }, data: { categoryId: toId } })
            await tx.transaction.updateMany({ where: { refundCategoryId: fromId }, data: { refundCategoryId: toId } })
            await tx.wish.updateMany({ where: { categoryId: fromId }, data: { categoryId: toId } })
            await tx.pluggyCategoryMap.updateMany({ where: { categoryId: fromId }, data: { categoryId: toId } })
            // Fila de revisão do banco: ids soltos, sem FK.
            await tx.pluggyPendingTransaction.updateMany({ where: { categoryId: fromId }, data: { categoryId: toId } })
            await tx.pluggyPendingTransaction.updateMany({ where: { suggestedCategoryId: fromId }, data: { suggestedCategoryId: toId } })

            // Regra do mesmo comerciante na mesma faixa seria a mesma regra duas vezes.
            const rules = await tx.categoryRule.findMany({ where: { userId, categoryId: { in: [fromId, toId] } } })
            const ruleKey = (r: (typeof rules)[number]) => `${r.merchantKey}|${String(r.minAmount)}|${String(r.maxAmount)}`
            const kept = new Set(rules.filter((r) => r.categoryId === toId).map(ruleKey))
            const repeated = rules.filter((r) => r.categoryId === fromId && kept.has(ruleKey(r))).map((r) => r.id)
            await tx.categoryRule.deleteMany({ where: { id: { in: repeated } } })
            await tx.categoryRule.updateMany({ where: { categoryId: fromId }, data: { categoryId: toId } })

            // Plano do mês: uma linha por categoria, então soma quando há as duas.
            for (const entry of await tx.monthPlanCategory.findMany({ where: { categoryId: fromId } })) {
                const target = await tx.monthPlanCategory.findUnique({ where: { planId_categoryId: { planId: entry.planId, categoryId: toId } } })
                if (!target) {
                    await tx.monthPlanCategory.update({ where: { id: entry.id }, data: { categoryId: toId } })
                    continue
                }
                const original = entry.originalPlannedVariable === null && target.originalPlannedVariable === null
                    ? null
                    : Number(entry.originalPlannedVariable ?? 0) + Number(target.originalPlannedVariable ?? 0)
                await tx.monthPlanCategory.update({
                    where: { id: target.id },
                    data: { plannedVariable: Number(entry.plannedVariable) + Number(target.plannedVariable), originalPlannedVariable: original },
                })
                await tx.monthPlanCategory.delete({ where: { id: entry.id } })
            }
            for (const plan of await tx.monthPlan.findMany({ where: { userId }, select: { id: true, originalSnapshot: true } })) {
                const snapshot = plan.originalSnapshot as Prisma.JsonObject | null
                const categories = mergeCategoryAmounts(snapshot?.categories, fromId, toId, 'plannedVariable')
                if (categories) await tx.monthPlan.update({ where: { id: plan.id }, data: { originalSnapshot: { ...snapshot, categories } as Prisma.InputJsonObject } })
            }
            const setting = await tx.setting.findUnique({ where: { userId }, select: { categoryGoals: true } })
            const goals = mergeCategoryAmounts(setting?.categoryGoals, fromId, toId, 'percentage')
            if (goals) await tx.setting.update({ where: { userId }, data: { categoryGoals: goals as Prisma.InputJsonArray } })

            await tx.category.delete({ where: { id: fromId } })
        }, { timeout: 20_000 })
    }
}
