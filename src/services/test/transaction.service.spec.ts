import { describe, it, expect, vi, beforeEach, Mocked } from 'vitest'
import { TransactionService } from '../transaction.service'
import { ITransactionRepository, TransactionWithDetails } from '../../types/protocols/transaction-repository.protocol'
import { IUserRepository } from '../../types/protocols/user-repository.protocol'
import { IFamilyRepository } from '../../types/protocols/family-repository.protocol'
import { ICardRepository } from '../../types/protocols/card-repository.protocol'
import { ICategoryRepository } from '../../types/protocols/category-repository.protocol'
import { IInvoiceUseCase } from '../../types/usecases/invoice.usecase'
import { AppError } from '../../errors/AppError'
import { User } from '@prisma/client'

const mockDate = new Date()

const mockPersonalUser: User = {
    id: 'user-id',
    email: 'user@test.com',
    name: 'User',
    passwordHash: 'hash',
    createdAt: mockDate,
    updatedAt: mockDate,
    accountType: 'PERSONAL',
    familyId: null,
}

const mockTransaction: TransactionWithDetails = {
    id: 'tx-1',
    description: 'Groceries',
    amount: 150.0 as any,
    type: 'EXPENSE',
    status: 'PAID',
    date: mockDate,
    recurrence: 'NONE',
    installments: null,
    currentInstallment: null,
    parentId: null,
    categoryId: 'cat-1',
    cardId: null,
    userId: 'user-id',
    createdAt: mockDate,
    updatedAt: mockDate,
    category: null,
    card: null
}

describe('TransactionService', () => {
    let mockTransactionRepository: Mocked<ITransactionRepository>
    let mockUserRepository: Mocked<IUserRepository>
    let mockFamilyRepository: Mocked<IFamilyRepository>
    let mockCardRepository: Mocked<ICardRepository>
    let mockCategoryRepository: Mocked<ICategoryRepository>
    let mockInvoiceService: Mocked<IInvoiceUseCase>
    let sut: TransactionService

    beforeEach(() => {
        mockTransactionRepository = {
            create: vi.fn(),
            findAll: vi.fn(),
            findAllForCouple: vi.fn(),
            findAllCompact: vi.fn(),
            findAllForCoupleCompact: vi.fn(),
            findById: vi.fn(),
            findByParentId: vi.fn(),
            findPendingWithInvoice: vi.fn(),
            findPendingByUserId: vi.fn(),
            findByCardAndMonth: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(),
            cancelSeriesFrom: vi.fn(),
            findInstallmentCandidates: vi.fn(),
            updateEach: vi.fn(),
            delete: vi.fn(),
            deleteAllByUserId: vi.fn(),
            countByCategory: vi.fn(),
        }

        mockUserRepository = {
            create: vi.fn(),
            findByEmail: vi.fn(),
            findById: vi.fn().mockResolvedValue(mockPersonalUser),
            update: vi.fn(),
            delete: vi.fn(),
        }

        mockFamilyRepository = {
            createFamily: vi.fn(),
            findFamilyById: vi.fn(),
            countPersonalMembers: vi.fn(),
            findCoupleAccount: vi.fn(),
            createInvite: vi.fn(),
            findPendingInviteByFamilyId: vi.fn(),
            findInviteByToken: vi.fn(),
            updateInvite: vi.fn(),
        }

        mockCardRepository = {
            create: vi.fn(),
            findAll: vi.fn(),
            // Padrão: cartão/categoria da própria conta (a checagem de dono passa).
            findById: vi.fn().mockImplementation(async (id: string) => ({ id, userId: 'user-id', hasCredit: false, hasDebit: true })),
            update: vi.fn(),
            delete: vi.fn(),
        }

        mockCategoryRepository = {
            create: vi.fn(),
            findAll: vi.fn(),
            findAllByUserIds: vi.fn(),
            findById: vi.fn().mockImplementation(async (id: string) => ({ id, userId: 'user-id', type: 'EXPENSE' })),
            update: vi.fn(),
            delete: vi.fn(),
            hasTransactions: vi.fn(),
        }

        mockInvoiceService = {
            getOrCreateInvoice: vi.fn(),
            resolveInvoiceIdForDate: vi.fn(),
            updateInvoice: vi.fn(),
            moveTransactionInvoice: vi.fn(),
        }

        sut = new TransactionService(mockTransactionRepository, mockUserRepository, mockFamilyRepository, mockCardRepository, mockCategoryRepository, mockInvoiceService)
    })

    describe('dono do cartão/categoria/transação-mãe', () => {
        const foreignCard = { id: 'card-b', userId: 'other-user', hasCredit: true, hasDebit: false } as any
        const foreignCategory = { id: 'cat-b', userId: 'other-user', type: 'EXPENSE' } as any

        it('create recusa cartão de outra conta sem gravar nada', async () => {
            mockCardRepository.findById.mockResolvedValue(foreignCard)

            await expect(sut.create('user-id', { description: 'x', amount: 1, type: 'EXPENSE', date: mockDate, cardId: 'card-b' }))
                .rejects.toThrow(new AppError('Cartão não encontrado', 404))
            expect(mockTransactionRepository.create).not.toHaveBeenCalled()
            expect(mockInvoiceService.resolveInvoiceIdForDate).not.toHaveBeenCalled()
        })

        it('create recusa categoria de outra conta', async () => {
            mockCategoryRepository.findById.mockResolvedValue(foreignCategory)

            await expect(sut.create('user-id', { description: 'x', amount: 1, type: 'EXPENSE', date: mockDate, categoryId: 'cat-b' }))
                .rejects.toThrow(new AppError('Categoria não encontrada', 404))
            expect(mockTransactionRepository.create).not.toHaveBeenCalled()
        })

        it('create recusa transação-mãe de outra conta', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, id: 'tx-b', userId: 'other-user' })

            await expect(sut.create('user-id', { description: 'x', amount: 1, type: 'EXPENSE', date: mockDate, parentId: 'tx-b' }))
                .rejects.toThrow(new AppError('Transação não encontrada', 404))
            expect(mockTransactionRepository.create).not.toHaveBeenCalled()
        })

        it('update recusa trocar pra categoria ou cartão de outra conta', async () => {
            mockTransactionRepository.findById.mockResolvedValue(mockTransaction)
            mockCategoryRepository.findById.mockResolvedValue(foreignCategory)
            await expect(sut.update('user-id', 'tx-1', { categoryId: 'cat-b' })).rejects.toThrow(new AppError('Categoria não encontrada', 404))

            mockCardRepository.findById.mockResolvedValue(foreignCard)
            await expect(sut.update('user-id', 'tx-1', { cardId: 'card-b' })).rejects.toThrow(new AppError('Cartão não encontrado', 404))
            expect(mockTransactionRepository.update).not.toHaveBeenCalled()
        })

        it('update da conta do casal aceita categoria do dono da transação', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE', familyId: 'family-1' })
            mockFamilyRepository.findFamilyById.mockResolvedValueOnce({
                id: 'family-1', name: 'F', createdAt: mockDate, updatedAt: mockDate,
                users: [{ ...mockPersonalUser, id: 'partner-a', familyId: 'family-1' }],
            } as any)
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, userId: 'partner-a', isCasal: true } as any)
            mockCategoryRepository.findById.mockResolvedValue({ id: 'cat-a', userId: 'partner-a', type: 'EXPENSE' } as any)
            mockTransactionRepository.update.mockResolvedValueOnce(mockTransaction)

            await sut.update('couple-id', 'tx-1', { categoryId: 'cat-a' })

            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', expect.objectContaining({ categoryId: 'cat-a' }))
        })

        it('markAsPaid recusa cartão de outra conta', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PENDING' })
            mockCardRepository.findById.mockResolvedValue(foreignCard)

            await expect(sut.markAsPaid('user-id', 'tx-1', 'card-b')).rejects.toThrow(new AppError('Cartão não encontrado', 404))
            expect(mockTransactionRepository.update).not.toHaveBeenCalled()
        })

        it('transfer recusa cartão de outra conta', async () => {
            mockCardRepository.findById.mockImplementation(async (id: string) => (id === 'card-b' ? foreignCard : { id, userId: 'user-id' }) as any)

            await expect(sut.transfer('user-id', 'card-a', 'card-b', 10)).rejects.toThrow(new AppError('Cartão não encontrado', 404))
            expect(mockTransactionRepository.create).not.toHaveBeenCalled()
        })
    })

    describe('create', () => {
        it('should create a transaction successfully', async () => {
            mockTransactionRepository.create.mockResolvedValueOnce(mockTransaction)
            const input = {
                description: 'Groceries',
                amount: 150.0,
                type: 'EXPENSE' as const,
                status: 'PAID' as const,
                date: mockDate,
                categoryId: 'cat-1'
            }

            const result = await sut.create('user-id', input)

            expect(mockTransactionRepository.create).toHaveBeenCalledWith({
                ...input,
                userId: 'user-id',
                merchantKey: 'groceries',
                categorizedBy: 'MANUAL',
                categorizedAt: expect.any(Date),
            })
            expect(result).toEqual(mockTransaction)
        })

        it('should create a transaction without category (inbox)', async () => {
            mockTransactionRepository.create.mockResolvedValueOnce(mockTransaction)

            await sut.create('user-id', {
                description: 'Padaria',
                amount: 10,
                type: 'EXPENSE',
                date: mockDate,
            })

            expect(mockTransactionRepository.create).toHaveBeenCalledWith(expect.objectContaining({
                categoryId: null,
                categorizedBy: null,
                categorizedAt: null,
                merchantKey: 'padaria',
            }))
        })

        it('should derive merchantKey from originalDescription and keep an informed categorizedBy', async () => {
            mockTransactionRepository.create.mockResolvedValueOnce(mockTransaction)

            await sut.create('user-id', {
                description: 'Lanche',
                originalDescription: 'IFD*SUBWAY 8f5489c',
                amount: 10,
                type: 'EXPENSE',
                date: mockDate,
                categoryId: 'cat-1',
                categorizedBy: 'MERCHANT',
            })

            expect(mockTransactionRepository.create).toHaveBeenCalledWith(expect.objectContaining({
                merchantKey: 'ifood',
                categorizedBy: 'MERCHANT',
            }))
        })

        it('should resolve and assign the invoice for a credit-only card expense', async () => {
            mockCardRepository.findById.mockResolvedValue({ id: 'card-1', userId: 'user-id', hasCredit: true, hasDebit: false } as any)
            mockInvoiceService.resolveInvoiceIdForDate.mockResolvedValueOnce('invoice-1')
            mockTransactionRepository.create.mockResolvedValueOnce(mockTransaction)

            const input = {
                description: 'Compra no crédito',
                amount: 100,
                type: 'EXPENSE' as const,
                date: mockDate,
                categoryId: 'cat-1',
                cardId: 'card-1',
            }

            await sut.create('user-id', input)

            expect(mockInvoiceService.resolveInvoiceIdForDate).toHaveBeenCalledWith('card-1', mockDate)
            expect(mockTransactionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ invoiceId: 'invoice-1' }))
        })

        it('should not resolve an invoice for a debit-only card expense', async () => {
            mockCardRepository.findById.mockResolvedValue({ id: 'card-1', userId: 'user-id', hasCredit: false, hasDebit: true } as any)
            mockTransactionRepository.create.mockResolvedValueOnce(mockTransaction)

            const input = {
                description: 'Compra no débito',
                amount: 100,
                type: 'EXPENSE' as const,
                date: mockDate,
                categoryId: 'cat-1',
                cardId: 'card-1',
            }

            await sut.create('user-id', input)

            expect(mockInvoiceService.resolveInvoiceIdForDate).not.toHaveBeenCalled()
        })

        it('should only resolve an invoice for the CREDIT side of a combined card', async () => {
            mockCardRepository.findById.mockResolvedValue({ id: 'card-combo', userId: 'user-id', hasCredit: true, hasDebit: true } as any)
            mockTransactionRepository.create.mockResolvedValue(mockTransaction)

            await sut.create('user-id', {
                description: 'Débito no cartão combinado',
                amount: 100,
                type: 'EXPENSE' as const,
                date: mockDate,
                categoryId: 'cat-1',
                cardId: 'card-combo',
                paymentMethod: 'DEBIT' as const,
            })
            expect(mockInvoiceService.resolveInvoiceIdForDate).not.toHaveBeenCalled()

            mockInvoiceService.resolveInvoiceIdForDate.mockResolvedValueOnce('invoice-1')
            await sut.create('user-id', {
                description: 'Crédito no cartão combinado',
                amount: 100,
                type: 'EXPENSE' as const,
                date: mockDate,
                categoryId: 'cat-1',
                cardId: 'card-combo',
                paymentMethod: 'CREDIT' as const,
            })
            expect(mockInvoiceService.resolveInvoiceIdForDate).toHaveBeenCalledTimes(1)
        })
    })

    describe('findAll', () => {
        it('should return all transactions with filters for a personal account', async () => {
            mockTransactionRepository.findAll.mockResolvedValueOnce([mockTransaction])

            const filters = { month: '2026-03', type: 'EXPENSE' as const }
            const result = await sut.findAll('user-id', filters)

            expect(mockTransactionRepository.findAll).toHaveBeenCalledWith({ userId: 'user-id', ...filters })
            expect(result).toEqual([mockTransaction])
        })

        it('should aggregate the couple account own transactions with isCasal-tagged ones from both partners', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE', familyId: 'family-1' })
            mockFamilyRepository.findFamilyById.mockResolvedValueOnce({
                id: 'family-1',
                name: 'Família',
                createdAt: mockDate,
                users: [
                    { ...mockPersonalUser, id: 'partner-a' },
                    { ...mockPersonalUser, id: 'partner-b' },
                    { ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE' },
                ],
            })
            mockTransactionRepository.findAllForCouple.mockResolvedValueOnce([mockTransaction])

            const filters = { month: '2026-03' }
            const result = await sut.findAll('couple-id', filters)

            expect(mockTransactionRepository.findAllForCouple).toHaveBeenCalledWith('couple-id', ['partner-a', 'partner-b'], filters)
            expect(mockTransactionRepository.findAll).not.toHaveBeenCalled()
            expect(result).toEqual([mockTransaction])
        })

        it('compact: lista enxuta, com os mesmos filtros (o compact não vai pro filtro)', async () => {
            mockTransactionRepository.findAllCompact.mockResolvedValueOnce([mockTransaction])

            const result = await sut.findAll('user-id', { month: '2026-03', compact: true })

            expect(mockTransactionRepository.findAllCompact).toHaveBeenCalledWith({ userId: 'user-id', month: '2026-03' })
            expect(mockTransactionRepository.findAll).not.toHaveBeenCalled()
            expect(result).toEqual([mockTransaction])
        })

        it('compact na conta do casal: lista enxuta com os isCasal dos parceiros', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE', familyId: 'family-1' })
            mockFamilyRepository.findFamilyById.mockResolvedValueOnce({
                id: 'family-1',
                name: 'Família',
                createdAt: mockDate,
                users: [{ ...mockPersonalUser, id: 'partner-a' }, { ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE' }],
            })
            mockTransactionRepository.findAllForCoupleCompact.mockResolvedValueOnce([mockTransaction])

            await sut.findAll('couple-id', { compact: true })

            expect(mockTransactionRepository.findAllForCoupleCompact).toHaveBeenCalledWith('couple-id', ['partner-a'], {})
            expect(mockTransactionRepository.findAllForCouple).not.toHaveBeenCalled()
        })
    })

    describe('findById', () => {
        it('should throw AppError if transaction is not found', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce(null)

            await expect(sut.findById('user-id', 'invalid-id')).rejects.toThrow(new AppError('Transação não encontrada', 404))
        })

        it('should throw AppError if transaction does not belong to user', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, userId: 'other-user' })

            await expect(sut.findById('user-id', 'invalid-id')).rejects.toThrow(new AppError('Transação não encontrada', 404))
        })

        it('should return transaction on success', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce(mockTransaction)

            const result = await sut.findById('user-id', 'tx-1')

            expect(result).toEqual(mockTransaction)
        })

        it('should let the couple account access an isCasal-tagged transaction of a personal sibling', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE', familyId: 'family-1' })
            mockFamilyRepository.findFamilyById.mockResolvedValueOnce({
                id: 'family-1',
                name: 'Família',
                createdAt: mockDate,
                users: [
                    { ...mockPersonalUser, id: 'partner-a' },
                    { ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE' },
                ],
            })
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, userId: 'partner-a', isCasal: true })

            const result = await sut.findById('couple-id', 'tx-1')

            expect(result.userId).toBe('partner-a')
        })

        it('should NOT let the couple account access a non-isCasal transaction of a personal sibling', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE', familyId: 'family-1' })
            mockFamilyRepository.findFamilyById.mockResolvedValueOnce({
                id: 'family-1',
                name: 'Família',
                createdAt: mockDate,
                users: [
                    { ...mockPersonalUser, id: 'partner-a' },
                    { ...mockPersonalUser, id: 'couple-id', accountType: 'COUPLE' },
                ],
            })
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, userId: 'partner-a', isCasal: false })

            await expect(sut.findById('couple-id', 'tx-1')).rejects.toThrow(new AppError('Transação não encontrada', 404))
        })
    })

    describe('update', () => {
        it('should throw AppError if transaction is not found or unauthorized', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce(null)

            await expect(sut.update('user-id', 'invalid-id', { amount: 200 })).rejects.toThrow(new AppError('Transação não encontrada', 404))
        })

        it('should update transaction on success', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce(mockTransaction)
            mockTransactionRepository.update.mockResolvedValueOnce({ ...mockTransaction, amount: 200 as any })

            const result = await sut.update('user-id', 'tx-1', { amount: 200 })

            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', { amount: 200 })
            expect(result.amount).toBe(200 as any)
        })

        it('should re-resolve the invoice when the date changes on a credit-card transaction', async () => {
            const newDate = new Date(2026, 5, 1)
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, cardId: 'card-1', type: 'EXPENSE' })
            mockCardRepository.findById.mockResolvedValue({ id: 'card-1', userId: 'user-id', hasCredit: true, hasDebit: false } as any)
            mockInvoiceService.resolveInvoiceIdForDate.mockResolvedValueOnce('invoice-2')
            mockTransactionRepository.update.mockResolvedValueOnce(mockTransaction)

            await sut.update('user-id', 'tx-1', { date: newDate })

            expect(mockInvoiceService.resolveInvoiceIdForDate).toHaveBeenCalledWith('card-1', newDate)
            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', { date: newDate, invoiceId: 'invoice-2' })
        })

        it('should not re-resolve the invoice when unrelated fields change (preserves a manual move)', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, cardId: 'card-1', type: 'EXPENSE' })
            mockTransactionRepository.update.mockResolvedValueOnce(mockTransaction)

            await sut.update('user-id', 'tx-1', { description: 'Novo nome' })

            expect(mockInvoiceService.resolveInvoiceIdForDate).not.toHaveBeenCalled()
            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', { description: 'Novo nome', merchantKey: 'novo nome' })
        })

        it('should mark categorizedBy MANUAL when a category is set and null when removed', async () => {
            mockTransactionRepository.findById.mockResolvedValue(mockTransaction)
            mockTransactionRepository.update.mockResolvedValue(mockTransaction)

            await sut.update('user-id', 'tx-1', { categoryId: 'cat-2' })
            expect(mockTransactionRepository.update).toHaveBeenLastCalledWith('tx-1', { categoryId: 'cat-2', categorizedBy: 'MANUAL', categorizedAt: expect.any(Date) })

            await sut.update('user-id', 'tx-1', { categoryId: null })
            expect(mockTransactionRepository.update).toHaveBeenLastCalledWith('tx-1', { categoryId: null, categorizedBy: null, categorizedAt: null })
        })

        it('should not touch merchantKey when description changes but originalDescription exists', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, originalDescription: 'IFD*X' } as any)
            mockTransactionRepository.update.mockResolvedValueOnce(mockTransaction)

            await sut.update('user-id', 'tx-1', { description: 'Lanche' })
            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', { description: 'Lanche' })
        })
    })

    describe('parcelas da mesma compra', () => {
        const parcel = (n: number, extra: object = {}) => ({
            ...mockTransaction, id: `p${n}`, description: `TV ${n}/3`, amount: 100 as any, installments: 3, currentInstallment: n,
            parentId: n === 1 ? null : 'p1', status: n < 3 ? 'PAID' : 'PENDING', isCasal: false, ...extra,
        }) as any
        const setup = (current: any, rows: any[]) => {
            mockTransactionRepository.findById.mockResolvedValue(current)
            mockTransactionRepository.findInstallmentCandidates.mockResolvedValue(rows)
            mockTransactionRepository.update.mockResolvedValue(current)
        }
        const updates = () => mockTransactionRepository.updateEach.mock.calls[0][0]

        it('sem scope, muda só a parcela editada', async () => {
            setup(parcel(2), [parcel(1), parcel(2), parcel(3)])
            await sut.update('user-id', 'p2', { categoryId: 'cat-2' })
            expect(mockTransactionRepository.updateEach).not.toHaveBeenCalled()
        })

        it('em todas: nome e categoria também nas pagas, valor só nas pendentes, data nunca', async () => {
            setup(parcel(2), [parcel(1), parcel(2), parcel(3)])
            await sut.update('user-id', 'p2', { description: 'Televisão 2/3', categoryId: 'cat-2', amount: 120, date: new Date('2026-05-05') }, 'SERIES')

            const [first, third] = updates()
            expect(first).toEqual({ id: 'p1', data: expect.objectContaining({ description: 'Televisão 1/3', categoryId: 'cat-2', categorizedBy: 'MANUAL' }) })
            expect(third).toEqual({ id: 'p3', data: expect.objectContaining({ description: 'Televisão 3/3', categoryId: 'cat-2', amount: 120 }) })
            expect(first.data).not.toHaveProperty('amount')
            expect(first.data).not.toHaveProperty('date')
            expect(third.data).not.toHaveProperty('date')
            expect(mockTransactionRepository.update).toHaveBeenCalledWith('p2', expect.objectContaining({ amount: 120 }))
        })

        it('o que não mudou nesta não é reescrito nas outras', async () => {
            setup(parcel(1), [parcel(1), parcel(2), parcel(3)])
            await sut.update('user-id', 'p1', { description: 'TV 1/3', categoryId: 'cat-1', amount: 100, isCasal: true }, 'SERIES')
            expect(updates()).toEqual([{ id: 'p2', data: { isCasal: true } }, { id: 'p3', data: { isCasal: true } }])
        })

        it('se as outras não gravam, esta também não muda', async () => {
            setup(parcel(1), [parcel(1), parcel(2)])
            mockTransactionRepository.updateEach.mockRejectedValue(new Error('banco fora'))
            await expect(sut.update('user-id', 'p1', { categoryId: 'cat-2' }, 'SERIES')).rejects.toThrow('banco fora')
            expect(mockTransactionRepository.update).not.toHaveBeenCalled()
        })

        it('categoria de outra conta não chega a nenhuma parcela', async () => {
            setup(parcel(1), [parcel(1), parcel(2)])
            mockCategoryRepository.findById.mockResolvedValue({ id: 'cat-b', userId: 'other-user', type: 'EXPENSE' } as any)
            await expect(sut.update('user-id', 'p1', { categoryId: 'cat-b' }, 'SERIES')).rejects.toThrow()
            expect(mockTransactionRepository.updateEach).not.toHaveBeenCalled()
        })

        it('a conta do casal só alcança as parcelas do casal', async () => {
            const couple = { ...mockPersonalUser, accountType: 'COUPLE' as const, familyId: 'fam' }
            mockUserRepository.findById.mockResolvedValue(couple)
            mockFamilyRepository.findFamilyById.mockResolvedValue({ id: 'fam', name: 'Família', createdAt: mockDate, users: [{ ...mockPersonalUser, id: 'ana' }, couple] })
            const theirs = (n: number, isCasal: boolean) => parcel(n, { userId: 'ana', isCasal })
            setup(theirs(1, true), [theirs(1, true), theirs(2, true), theirs(3, false)])
            await sut.update('user-id', 'p1', { categoryId: 'cat-2' }, 'SERIES')
            expect(mockTransactionRepository.findInstallmentCandidates).toHaveBeenCalledWith('ana', expect.anything())
            expect(updates().map((u) => u.id)).toEqual(['p2'])
        })

        it('conta as parcelas para a pergunta; compra à vista não tem', async () => {
            setup(parcel(2), [parcel(1), parcel(2), parcel(3)])
            expect(await sut.getInstallments('user-id', 'p2')).toEqual({ current: 2, installments: 3, count: 3, pendingCount: 1 })
            setup(mockTransaction, [])
            expect(await sut.getInstallments('user-id', 'tx-1')).toBeNull()
        })
    })

    describe('delete', () => {
        it('should throw AppError if transaction is not found or unauthorized', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce(null)

            await expect(sut.delete('user-id', 'invalid-id')).rejects.toThrow(new AppError('Transação não encontrada', 404))
        })

        it('should delete transaction on success', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce(mockTransaction)

            await sut.delete('user-id', 'tx-1')

            expect(mockTransactionRepository.delete).toHaveBeenCalledWith('tx-1')
        })

        it('apagar um lançamento que veio do banco guarda o id para o sync não trazer de volta', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, externalId: 'pluggy-1' })
            mockTransactionRepository.ignoreExternalIds = vi.fn()

            await sut.delete('user-id', 'tx-1')

            expect(mockTransactionRepository.delete).toHaveBeenCalledWith('tx-1')
            expect(mockTransactionRepository.ignoreExternalIds).toHaveBeenCalledWith(mockTransaction.userId, ['pluggy-1'])
        })
    })

    describe('deleteAll', () => {
        it('deletes every transaction for the user and returns the count', async () => {
            mockTransactionRepository.deleteAllByUserId.mockResolvedValueOnce({ count: 7 })

            const result = await sut.deleteAll('user-id')

            expect(mockTransactionRepository.deleteAllByUserId).toHaveBeenCalledWith('user-id')
            expect(result).toEqual({ deletedCount: 7 })
        })
    })

    describe('markAsPaid', () => {
        it('should throw AppError if transaction is already paid', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PAID' })

            await expect(sut.markAsPaid('user-id', 'tx-1')).rejects.toThrow(new AppError('Transação já está paga', 400))
        })

        it('should update status to PAID and update date and card if provided', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PENDING' })
            mockTransactionRepository.update.mockResolvedValueOnce({ ...mockTransaction, status: 'PAID', cardId: 'new-card' })

            await sut.markAsPaid('user-id', 'tx-1', 'new-card', '2026-03-03')

            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', expect.objectContaining({
                status: 'PAID',
                cardId: 'new-card',
                date: new Date('2026-03-03')
            }))
        })

        it('should update status to PAID without cardId and confirmDate if not provided', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PENDING' })
            mockTransactionRepository.update.mockResolvedValueOnce({ ...mockTransaction, status: 'PAID' })

            await sut.markAsPaid('user-id', 'tx-1')

            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', {
                status: 'PAID'
            })
        })

        it('records who paid when it is the owner', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PENDING' })
            mockUserRepository.findById.mockResolvedValue(null)
            mockTransactionRepository.update.mockResolvedValueOnce({ ...mockTransaction, status: 'PAID' })

            await sut.markAsPaid('user-id', 'tx-1', undefined, undefined, 'user-id')

            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', { status: 'PAID', paidByUserId: 'user-id' })
        })

        it('refuses a payer outside the couple', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PENDING' })
            mockUserRepository.findById.mockResolvedValue(null)

            await expect(sut.markAsPaid('user-id', 'tx-1', undefined, undefined, 'stranger')).rejects.toThrow(AppError)
            expect(mockTransactionRepository.update).not.toHaveBeenCalled()
        })
    })

    describe('cancel', () => {
        it('should throw AppError if transaction is already cancelled', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'CANCELLED' })

            await expect(sut.cancel('user-id', 'tx-1')).rejects.toThrow(new AppError('Transação já está cancelada', 400))
        })

        it('should update status to CANCELLED', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, status: 'PENDING' })
            mockTransactionRepository.update.mockResolvedValueOnce({ ...mockTransaction, status: 'CANCELLED' })

            await sut.cancel('user-id', 'tx-1')

            expect(mockTransactionRepository.update).toHaveBeenCalledWith('tx-1', { status: 'CANCELLED' })
        })
    })

    describe('cancelRecurrence', () => {
        it('should throw AppError if transaction is not part of a recurrence', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, recurrence: 'NONE', parentId: null })

            await expect(sut.cancelRecurrence('user-id', 'tx-1')).rejects.toThrow(
                new AppError('Esta transação não faz parte de uma recorrência', 400),
            )
        })

        it('should cancel the series from the head id when transaction is the head', async () => {
            mockTransactionRepository.findById.mockResolvedValueOnce({ ...mockTransaction, recurrence: 'MONTHLY', parentId: null })
            mockTransactionRepository.cancelSeriesFrom.mockResolvedValueOnce({ count: 5 })

            const result = await sut.cancelRecurrence('user-id', 'tx-1')

            expect(mockTransactionRepository.cancelSeriesFrom).toHaveBeenCalledWith('user-id', 'tx-1', mockTransaction.date)
            expect(result).toEqual({ cancelledCount: 5 })
        })

        it('should cancel the series from the parent id when transaction is a child occurrence', async () => {
            const childDate = new Date('2026-06-01')
            mockTransactionRepository.findById.mockResolvedValueOnce({
                ...mockTransaction,
                id: 'tx-child',
                date: childDate,
                recurrence: 'MONTHLY',
                parentId: 'tx-head',
            })
            mockTransactionRepository.cancelSeriesFrom.mockResolvedValueOnce({ count: 3 })

            const result = await sut.cancelRecurrence('user-id', 'tx-child')

            expect(mockTransactionRepository.cancelSeriesFrom).toHaveBeenCalledWith('user-id', 'tx-head', childDate)
            expect(result).toEqual({ cancelledCount: 3 })
        })
    })

    // Cartão combinado que fecha dia 4.
    const combo = { hasCredit: true, hasDebit: true, closingDate: 4 }
    const purchase = { ...mockTransaction, cardId: 'card-1', paymentMethod: 'CREDIT', card: combo, invoice: { year: 2026, month: 3 } } as any

    describe('payFullInvoice', () => {
        it('não paga a compra da fatura seguinte nem a conta recorrente no débito do mesmo cartão', async () => {
            mockTransactionRepository.findPendingWithInvoice.mockResolvedValueOnce([
                { ...purchase, id: 'da-fatura', date: new Date(2026, 2, 2, 12) },
                { ...purchase, id: 'depois-do-fechamento', date: new Date(2026, 2, 10, 12), invoice: { year: 2026, month: 4 } },
                { ...purchase, id: 'recorrente-no-debito', date: new Date(2026, 2, 8, 12), paymentMethod: 'DEBIT', invoice: null },
            ])
            mockTransactionRepository.updateMany.mockResolvedValueOnce({ count: 1 })

            await sut.payFullInvoice('user-id', 'card-1', '2026-03')

            expect(mockTransactionRepository.updateMany).toHaveBeenCalledWith(['da-fatura'], { status: 'PAID' })
        })

        it('should throw AppError if no pending transactions are found for the invoice', async () => {
            mockTransactionRepository.findPendingWithInvoice.mockResolvedValueOnce([]) // Empty

            await expect(sut.payFullInvoice('user-id', 'card-1', '2026-03')).rejects.toThrow(new AppError('Nenhuma transação pendente encontrada para esta fatura', 400))
        })

        it('should update all pending transactions of the specific invoice month to PAID', async () => {
            const tx1 = { ...purchase, id: '1', date: new Date('2026-03-15') }
            const tx2 = { ...purchase, id: '2', date: new Date('2026-03-20') }
            const txOutsideMonth = { ...purchase, id: '3', date: new Date('2026-04-05'), invoice: { year: 2026, month: 4 } }

            mockTransactionRepository.findPendingWithInvoice.mockResolvedValueOnce([tx1, tx2, txOutsideMonth])

            mockTransactionRepository.updateMany.mockResolvedValueOnce({ count: 2 })

            const result = await sut.payFullInvoice('user-id', 'card-1', '2026-03')

            expect(mockTransactionRepository.updateMany).toHaveBeenCalledWith(['1', '2'], { status: 'PAID' })
            expect(result.paidCount).toBe(2)
        })
    })

    describe('payPartialInvoice', () => {
        it('should throw AppError if amount is less or equal to zero', async () => {
            await expect(sut.payPartialInvoice('user-id', 'card-1', '2026-03', 0)).rejects.toThrow(new AppError('Valor deve ser maior que zero', 400))
            await expect(sut.payPartialInvoice('user-id', 'card-1', '2026-03', -100)).rejects.toThrow(new AppError('Valor deve ser maior que zero', 400))
        })

        it('should throw AppError if amount exceeds total pending', async () => {
            const tx1 = { ...purchase, amount: 100, date: new Date('2026-03-15') } as any
            mockTransactionRepository.findPendingWithInvoice.mockResolvedValueOnce([tx1])

            await expect(sut.payPartialInvoice('user-id', 'card-1', '2026-03', 150)).rejects.toThrow(new AppError('Valor excede o total pendente da fatura', 400))
        })

        it('should partially pay the oldest transactions that fit exactly in the amount', async () => {
            const tx1 = { ...purchase, id: '1', amount: 50, date: new Date('2026-03-10') } as any
            const tx2 = { ...purchase, id: '2', amount: 100, date: new Date('2026-03-12') } as any
            const tx3 = { ...purchase, id: '3', amount: 200, date: new Date('2026-03-15') } as any

            mockTransactionRepository.findPendingWithInvoice.mockResolvedValueOnce([tx3, tx1, tx2]) // Unsorted mock

            mockTransactionRepository.updateMany.mockResolvedValueOnce({ count: 2 })

            // Only 150 should pay tx1 (50) and tx2 (100)
            const result = await sut.payPartialInvoice('user-id', 'card-1', '2026-03', 150)

            expect(mockTransactionRepository.updateMany).toHaveBeenCalledWith(['1', '2'], { status: 'PAID' })
            expect(result.paidCount).toBe(2)
        })

        it('should handle when amount is not enough to pay any transaction', async () => {
            const tx1 = { ...purchase, id: '1', amount: 50, date: new Date('2026-03-10') } as any
            mockTransactionRepository.findPendingWithInvoice.mockResolvedValueOnce([tx1])

            const result = await sut.payPartialInvoice('user-id', 'card-1', '2026-03', 10)

            expect(mockTransactionRepository.updateMany).not.toHaveBeenCalled()
            expect(result.paidCount).toBe(0)
        })
    })

    describe('getPendingVisible', () => {
        it('should exclude credit card transactions and group recurrences by parentId or description, picking the oldest', async () => {
            const t1 = { ...mockTransaction, id: 't1', date: new Date('2026-03-10'), cardId: null, recurrence: 'NONE' as any, installments: null }
            const t2Cc = { ...mockTransaction, id: 't2', date: new Date('2026-03-11'), cardId: 'credit-1' }
            const t3RecurOld = { ...mockTransaction, id: 't3', date: new Date('2026-03-01'), cardId: null, recurrence: 'MONTHLY' as any, parentId: 'p1' }
            const t4RecurNew = { ...mockTransaction, id: 't4', date: new Date('2026-04-01'), cardId: null, recurrence: 'MONTHLY' as any, parentId: 'p1' }

            mockTransactionRepository.findPendingByUserId.mockResolvedValueOnce([t1, t2Cc, t3RecurOld, t4RecurNew])

            const result = await sut.getPendingVisible('user-id', ['credit-1'])

            expect(result).toHaveLength(2)
            expect(result.some(t => t.id === 't1')).toBe(true)
            expect(result.some(t => t.id === 't3')).toBe(true) // Oldest recurrence taken
            expect(result.some(t => t.id === 't4')).toBe(false) // Newer grouped recurrence is skipped
            expect(result.some(t => t.id === 't2')).toBe(false) // Credit card skipped
        })

        it('should include single transactions and group installments by description', async () => {
            const t1 = { ...mockTransaction, id: 't1', date: new Date('2026-03-10'), cardId: 'another-card' } // Not in array
            const t2InstOld = { ...mockTransaction, id: 't2', date: new Date('2026-03-01'), recurrence: 'NONE' as any, installments: 5, description: 'TV', parentId: null }
            const t3InstNew = { ...mockTransaction, id: 't3', date: new Date('2026-04-01'), recurrence: 'NONE' as any, installments: 5, description: 'TV', parentId: null }

            mockTransactionRepository.findPendingByUserId.mockResolvedValueOnce([t1, t2InstOld, t3InstNew])

            const result = await sut.getPendingVisible('user-id', [])

            expect(result).toHaveLength(2)
            expect(result.some(t => t.id === 't1')).toBe(true)
            expect(result.some(t => t.id === 't2')).toBe(true)
            expect(result.some(t => t.id === 't3')).toBe(false)
        })
    })

    describe('transfer', () => {
        it('should throw AppError if accounts are the same or amount is invalid', async () => {
            await expect(sut.transfer('user-id', 'acc-1', 'acc-1', 100)).rejects.toThrow(new AppError('Selecione contas diferentes', 400))
            await expect(sut.transfer('user-id', 'acc-1', 'acc-2', 0)).rejects.toThrow(new AppError('Valor deve ser maior que zero', 400))
        })

        it('should create an EXPENSE for fromCard and INCOME for toCard', async () => {
            mockTransactionRepository.create.mockResolvedValueOnce({} as any).mockResolvedValueOnce({} as any)

            const result = await sut.transfer('user-id', 'card-1', 'card-2', 500, 'Saving test')

            expect(mockTransactionRepository.create).toHaveBeenCalledTimes(2)

            // Expense call
            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
                amount: 500,
                type: 'EXPENSE',
                cardId: 'card-1',
                categoryId: 'transfer_expense',
                description: 'Saving test'
            }))

            // Income call
            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
                amount: 500,
                type: 'INCOME',
                cardId: 'card-2',
                categoryId: 'transfer_income',
                description: 'Saving test'
            }))

            expect(result.success).toBe(true)
        })

        it('should create transfer without description using default message', async () => {
            mockTransactionRepository.create.mockResolvedValueOnce({} as any).mockResolvedValueOnce({} as any)

            const result = await sut.transfer('user-id', 'card-1', 'card-2', 500)

            expect(mockTransactionRepository.create).toHaveBeenCalledTimes(2)

            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
                description: 'Transferência entre contas'
            }))

            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
                description: 'Transferência entre contas'
            }))
            expect(result.success).toBe(true)
        })
    })

    describe('transferToFamilyMember', () => {
        const fromUser = { ...mockPersonalUser, id: 'user-id', name: 'Me', familyId: 'family-1' }
        const toUser = { ...mockPersonalUser, id: 'partner-id', name: 'Partner', familyId: 'family-1', accountType: 'PERSONAL' as const }

        const validDto = { fromCardId: 'card-mine', toMemberId: 'partner-id', toCardId: 'card-partner', amount: 100, description: 'Ajuda no aluguel' }

        it('should throw if amount is invalid', async () => {
            await expect(sut.transferToFamilyMember('user-id', { ...validDto, amount: 0 })).rejects.toThrow(new AppError('Valor deve ser maior que zero', 400))
        })

        it('should throw if user has no family', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...fromUser, familyId: null })
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(AppError)
        })

        it('should throw if trying to transfer to self', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser)
            await expect(sut.transferToFamilyMember('user-id', { ...validDto, toMemberId: 'user-id' })).rejects.toThrow(new AppError('Selecione um parceiro diferente de você', 400))
        })

        it('should throw if target member is not a personal sibling in the same family', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(null)
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(new AppError('Destinatário inválido', 400))

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce({ ...toUser, familyId: 'other-family' })
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(new AppError('Destinatário inválido', 400))

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce({ ...toUser, accountType: 'COUPLE' })
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(new AppError('Destinatário inválido', 400))
        })

        it('should throw if fromCard is not mine or is not debit-capable', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce(null)
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(/origem inválida/)

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce({ id: 'card-mine', userId: 'other-user', hasDebit: true } as any)
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(/origem inválida/)

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce({ id: 'card-mine', userId: 'user-id', hasDebit: false } as any)
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(/origem inválida/)
        })

        it('should throw if toCard does not belong to the target member or is not debit-capable', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById
                .mockResolvedValueOnce({ id: 'card-mine', userId: 'user-id', hasDebit: true } as any)
                .mockResolvedValueOnce({ id: 'card-partner', userId: 'someone-else', hasDebit: true } as any)
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(/destino inválida/)

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById
                .mockResolvedValueOnce({ id: 'card-mine', userId: 'user-id', hasDebit: true } as any)
                .mockResolvedValueOnce({ id: 'card-partner', userId: 'partner-id', hasCredit: true, hasDebit: false } as any)
            await expect(sut.transferToFamilyMember('user-id', validDto)).rejects.toThrow(/destino inválida/)
        })

        it('should create an EXPENSE under my account and an INCOME under the partner account, creating the Transferência Familiar category if missing', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById
                .mockResolvedValueOnce({ id: 'card-mine', userId: 'user-id', hasDebit: true } as any)
                .mockResolvedValueOnce({ id: 'card-partner', userId: 'partner-id', hasDebit: true } as any)
            mockCategoryRepository.findAll.mockResolvedValueOnce([]).mockResolvedValueOnce([])
            mockCategoryRepository.create
                .mockResolvedValueOnce({ id: 'cat-expense-mine' } as any)
                .mockResolvedValueOnce({ id: 'cat-income-partner' } as any)
            mockTransactionRepository.create.mockResolvedValueOnce({} as any).mockResolvedValueOnce({} as any)

            const result = await sut.transferToFamilyMember('user-id', validDto)

            expect(mockCategoryRepository.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ userId: 'user-id', name: 'Transferência Familiar', type: 'EXPENSE' }))
            expect(mockCategoryRepository.create).toHaveBeenNthCalledWith(2, expect.objectContaining({ userId: 'partner-id', name: 'Transferência Familiar', type: 'INCOME' }))

            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(1, expect.objectContaining({
                userId: 'user-id',
                amount: 100,
                type: 'EXPENSE',
                cardId: 'card-mine',
                categoryId: 'cat-expense-mine',
                description: 'Ajuda no aluguel',
            }))

            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(2, expect.objectContaining({
                userId: 'partner-id',
                amount: 100,
                type: 'INCOME',
                cardId: 'card-partner',
                categoryId: 'cat-income-partner',
                description: 'Ajuda no aluguel',
            }))

            expect(result.success).toBe(true)
        })

        it('should reuse an existing Transferência Familiar category instead of creating a duplicate', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById
                .mockResolvedValueOnce({ id: 'card-mine', userId: 'user-id', hasDebit: true } as any)
                .mockResolvedValueOnce({ id: 'card-partner', userId: 'partner-id', hasDebit: true } as any)
            mockCategoryRepository.findAll
                .mockResolvedValueOnce([{ id: 'existing-expense', name: 'Transferência Familiar', type: 'EXPENSE' } as any])
                .mockResolvedValueOnce([{ id: 'existing-income', name: 'Transferência Familiar', type: 'INCOME' } as any])
            mockTransactionRepository.create.mockResolvedValueOnce({} as any).mockResolvedValueOnce({} as any)

            await sut.transferToFamilyMember('user-id', validDto)

            expect(mockCategoryRepository.create).not.toHaveBeenCalled()
            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(1, expect.objectContaining({ categoryId: 'existing-expense' }))
            expect(mockTransactionRepository.create).toHaveBeenNthCalledWith(2, expect.objectContaining({ categoryId: 'existing-income' }))
        })
    })

    describe('createTransactionForFamilyMember', () => {
        const fromUser = { ...mockPersonalUser, id: 'user-id', name: 'Me', familyId: 'family-1' }
        const toUser = { ...mockPersonalUser, id: 'partner-id', name: 'Partner', familyId: 'family-1', accountType: 'PERSONAL' as const }

        const validDto = {
            toMemberId: 'partner-id',
            toCardId: 'card-partner',
            amount: 100,
            date: '2026-09-02T00:00:00.000Z',
            type: 'INCOME' as const,
            description: 'Transferência para Partner',
        }

        it('should throw if amount is invalid', async () => {
            await expect(sut.createTransactionForFamilyMember('user-id', { ...validDto, amount: 0 })).rejects.toThrow(new AppError('Valor deve ser maior que zero', 400))
        })

        it('should throw if user has no family', async () => {
            mockUserRepository.findById.mockResolvedValueOnce({ ...fromUser, familyId: null })
            await expect(sut.createTransactionForFamilyMember('user-id', validDto)).rejects.toThrow(AppError)
        })

        it('should throw if trying to create for self', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser)
            await expect(sut.createTransactionForFamilyMember('user-id', { ...validDto, toMemberId: 'user-id' })).rejects.toThrow(new AppError('Selecione um parceiro diferente de você', 400))
        })

        it('should throw if target member is not a personal sibling in the same family', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(null)
            await expect(sut.createTransactionForFamilyMember('user-id', validDto)).rejects.toThrow(new AppError('Destinatário inválido', 400))

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce({ ...toUser, familyId: 'other-family' })
            await expect(sut.createTransactionForFamilyMember('user-id', validDto)).rejects.toThrow(new AppError('Destinatário inválido', 400))

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce({ ...toUser, accountType: 'COUPLE' })
            await expect(sut.createTransactionForFamilyMember('user-id', validDto)).rejects.toThrow(new AppError('Destinatário inválido', 400))
        })

        it('should throw if toCard does not belong to the target member or is not debit-capable', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce({ id: 'card-partner', userId: 'someone-else', hasDebit: true } as any)
            await expect(sut.createTransactionForFamilyMember('user-id', validDto)).rejects.toThrow(/destino inválida/)

            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce({ id: 'card-partner', userId: 'partner-id', hasCredit: true, hasDebit: false } as any)
            await expect(sut.createTransactionForFamilyMember('user-id', validDto)).rejects.toThrow(/destino inválida/)
        })

        it('should create a single transaction under the partner account, using the given date and type, creating the Transferência Familiar category if missing', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce({ id: 'card-partner', userId: 'partner-id', hasDebit: true } as any)
            mockCategoryRepository.findAll.mockResolvedValueOnce([])
            mockCategoryRepository.create.mockResolvedValueOnce({ id: 'cat-income-partner' } as any)
            mockTransactionRepository.create.mockResolvedValueOnce({} as any)

            const result = await sut.createTransactionForFamilyMember('user-id', validDto)

            expect(mockCategoryRepository.create).toHaveBeenCalledWith(expect.objectContaining({ userId: 'partner-id', name: 'Transferência Familiar', type: 'INCOME' }))
            expect(mockTransactionRepository.create).toHaveBeenCalledTimes(1)
            expect(mockTransactionRepository.create).toHaveBeenCalledWith(expect.objectContaining({
                userId: 'partner-id',
                amount: 100,
                type: 'INCOME',
                cardId: 'card-partner',
                categoryId: 'cat-income-partner',
                description: 'Transferência para Partner',
                date: new Date('2026-09-02T00:00:00.000Z'),
            }))
            expect(result.success).toBe(true)
        })

        it('should reuse an existing Transferência Familiar category instead of creating a duplicate', async () => {
            mockUserRepository.findById.mockResolvedValueOnce(fromUser).mockResolvedValueOnce(toUser)
            mockCardRepository.findById.mockResolvedValueOnce({ id: 'card-partner', userId: 'partner-id', hasDebit: true } as any)
            mockCategoryRepository.findAll.mockResolvedValueOnce([{ id: 'existing-income', name: 'Transferência Familiar', type: 'INCOME' } as any])
            mockTransactionRepository.create.mockResolvedValueOnce({} as any)

            await sut.createTransactionForFamilyMember('user-id', validDto)

            expect(mockCategoryRepository.create).not.toHaveBeenCalled()
            expect(mockTransactionRepository.create).toHaveBeenCalledWith(expect.objectContaining({ categoryId: 'existing-income' }))
        })
    })
})
