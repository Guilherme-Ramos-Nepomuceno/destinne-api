import { afterAll, describe, expect, it } from 'vitest'
import { prisma } from '../../config/prisma'
import { TransactionRepository } from '../../repositories/transaction.repository'
import { UserRepository } from '../../repositories/user.repository'
import { purchaseOf } from '../../utils/installment-purchase'
import { createUser } from './account-fixture'

afterAll(async () => {
    await prisma.$disconnect()
})

describe('parcelas da mesma compra (banco real)', () => {
    it('acha as do banco no mesmo cartão e grava uma mudança diferente em cada', async () => {
        const user = await createUser(prisma)
        const userId = user.id
        const [card, other] = await Promise.all(['A', 'B'].map((name) => prisma.card.create({ data: { userId, name, bankName: 'BB', lastDigits: '0000', color: '#111' } })))
        const parcel = (n: number, extra: object = {}) =>
            prisma.transaction.create({
                data: {
                    userId, cardId: card.id, type: 'EXPENSE', status: 'PAID', amount: 160.97, date: new Date(`2026-0${n}-10`),
                    description: `LOJA X PARC 0${n}/09`, originalDescription: `LOJA X PARC 0${n}/09`, externalId: `${userId}-${n}-${Math.random()}`, ...extra,
                },
            })
        const first = await parcel(1)
        const second = await parcel(2, { amount: 160.87 })
        await parcel(3, { cardId: other.id })
        await parcel(4, { status: 'CANCELLED' })
        await parcel(5, { amount: 90 })

        const repository = new TransactionRepository()
        const rows = await repository.findInstallmentCandidates(userId, { rootId: first.id, cardId: card.id, type: 'EXPENSE', amount: 160.97 })
        const purchase = purchaseOf(rows.find((r) => r.id === first.id)!, rows)
        expect(purchase?.map((r) => r.id)).toEqual([first.id, second.id])

        await repository.updateEach([{ id: first.id, data: { description: 'TV 01/09' } }, { id: second.id, data: { description: 'TV 02/09' } }])
        const saved = await prisma.transaction.findMany({ where: { id: { in: [first.id, second.id] } }, orderBy: { date: 'asc' } })
        expect(saved.map((t) => t.description)).toEqual(['TV 01/09', 'TV 02/09'])

        await new UserRepository().deleteAccount(userId)
    })
})
