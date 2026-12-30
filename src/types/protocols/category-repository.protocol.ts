import { Prisma, Category } from '@prisma/client'

export interface ICategoryRepository {
    create(data: Prisma.CategoryUncheckedCreateInput): Promise<Category>
    findAll(userId: string): Promise<Category[]>
    findAllByUserIds(userIds: string[]): Promise<Category[]>
    findById(id: string): Promise<Category | null>
    update(id: string, data: Prisma.CategoryUncheckedUpdateInput): Promise<Category>
    delete(id: string): Promise<Category>
    hasTransactions(id: string): Promise<boolean>
    countTransactionsByCategory(userId: string): Promise<Map<string, number>>
    // Passa tudo de `fromId` para `toId` e apaga `fromId`, tudo ou nada.
    merge(userId: string, fromId: string, toId: string): Promise<void>
}
