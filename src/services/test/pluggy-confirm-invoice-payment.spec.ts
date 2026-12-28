import { describe, it, expect, vi } from 'vitest'
import { PluggyService } from '../pluggy.service'
import { AppError } from '../../errors/AppError'

vi.mock('pluggy-sdk', () => ({ PluggyClient: vi.fn() }))
vi.mock('../../config/crypto', () => ({ encrypt: (v: string) => v, decrypt: (v: string) => v }))

// "Sim, é o pagamento da fatura" na revisão do banco.
describe('PluggyService.confirmPending — pagamento de fatura', () => {
    const payment = {
        id: 'row-1',
        externalId: 'ext-pagamento',
        date: new Date(2026, 11, 1, 12),
        amount: 900,
        type: 'EXPENSE',
        originalDescription: 'PGTO CARTAO',
        description: 'PGTO CARTAO',
        categoryId: null,
        suggestedCategoryId: null,
        include: true,
        matchedInvoiceCardId: 'card-1',
        matchedInvoiceMonth: '2027-01',
        invoicePaymentDecision: 'YES',
        matchedManualTransactionId: null,
        duplicateDecision: null,
        accountMapping: { cardId: 'card-1', paymentMethod: 'DEBIT', itemId: 'item-1' },
    }

    function build(bankLinked: boolean) {
        const pluggyRepository: any = { findPendingByIds: vi.fn().mockResolvedValue([payment]), deletePendingByIds: vi.fn() }
        const transactionService: any = { payFullInvoice: vi.fn().mockResolvedValue({ paidCount: 3 }), create: vi.fn().mockResolvedValue({}) }
        const categoryRepository: any = {
            findAll: vi.fn().mockResolvedValue([]),
            create: vi.fn().mockResolvedValue({ id: 'cat-fatura' }),
            update: vi.fn().mockResolvedValue({ id: 'cat-fatura' }),
        }
        const bankSyncService: any = {
            cardHasBankCredit: vi.fn().mockResolvedValue(bankLinked),
            assignBillInvoices: vi.fn(),
            settlePaidInvoices: vi.fn().mockResolvedValue(0),
        }
        const sut = new PluggyService(
            pluggyRepository, {} as any, {} as any, {} as any, transactionService,
            categoryRepository, {} as any, {} as any, {} as any, {} as any, {} as any, bankSyncService,
        )
        return { sut, pluggyRepository, transactionService, bankSyncService }
    }

    it('cartão ligado ao banco: registra a saída e deixa as compras para o banco quitar', async () => {
        const { sut, pluggyRepository, transactionService, bankSyncService } = build(true)

        const result = await sut.confirmPending('user-1', ['row-1'])

        expect(transactionService.payFullInvoice).not.toHaveBeenCalled()
        expect(transactionService.create).toHaveBeenCalledTimes(1)
        expect(transactionService.create).toHaveBeenCalledWith('user-1', expect.objectContaining({ externalId: 'ext-pagamento', status: 'PAID', amount: 900 }))
        expect(bankSyncService.settlePaidInvoices).toHaveBeenCalledWith('user-1')
        expect(pluggyRepository.deletePendingByIds).toHaveBeenCalledWith(['row-1'])
        expect(result.settledCount).toBe(1)
    })

    it('cartão sem banco: dá baixa nas compras daquela fatura', async () => {
        const { sut, transactionService } = build(false)
        await sut.confirmPending('user-1', ['row-1'])
        expect(transactionService.payFullInvoice).toHaveBeenCalledWith('user-1', 'card-1', '2027-01')
        expect(transactionService.create).toHaveBeenCalledTimes(1)
    })

    it('cartão sem banco e nada pendente: registra a saída do mesmo jeito', async () => {
        const { sut, transactionService } = build(false)
        transactionService.payFullInvoice.mockRejectedValue(new AppError('Nenhuma transação pendente encontrada para esta fatura', 400))
        const result = await sut.confirmPending('user-1', ['row-1'])
        expect(transactionService.create).toHaveBeenCalledTimes(1)
        expect(result.rowErrors).toEqual([])
    })
})
