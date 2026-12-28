import { describe, it, expect } from 'vitest'
import { isInvoicePurchase, purchaseInvoiceMonth } from '../invoice-purchases'

const combo = { hasCredit: true, hasDebit: true, closingDate: 4 }
const creditOnly = { hasCredit: true, hasDebit: false, closingDate: 4 }
const purchase = (overrides: any = {}) => ({ type: 'EXPENSE', date: new Date(2026, 11, 10, 12), paymentMethod: 'CREDIT', card: combo, ...overrides })

describe('isInvoicePurchase', () => {
    it('no cartão combinado, só o lado crédito é fatura', () => {
        expect(isInvoicePurchase(purchase())).toBe(true)
        expect(isInvoicePurchase(purchase({ paymentMethod: 'DEBIT' }))).toBe(false)
        expect(isInvoicePurchase(purchase({ paymentMethod: null }))).toBe(false)
    })

    it('no cartão só-crédito, o lado é implícito', () => {
        expect(isInvoicePurchase(purchase({ paymentMethod: null, card: creditOnly }))).toBe(true)
    })

    it('receita, conta sem crédito e lançamento sem cartão ficam de fora', () => {
        expect(isInvoicePurchase(purchase({ type: 'INCOME' }))).toBe(false)
        expect(isInvoicePurchase(purchase({ card: { hasCredit: false, hasDebit: true } }))).toBe(false)
        expect(isInvoicePurchase(purchase({ card: null }))).toBe(false)
    })
})

describe('purchaseInvoiceMonth', () => {
    it('vale a fatura atribuída, não o mês da compra', () => {
        expect(purchaseInvoiceMonth(purchase({ invoice: { year: 2027, month: 1 } }))).toBe('2027-01')
    })

    it('sem fatura atribuída, cai pelo dia de fechamento (e vira o ano)', () => {
        expect(purchaseInvoiceMonth(purchase({ date: new Date(2026, 11, 3, 12) }))).toBe('2026-12')
        expect(purchaseInvoiceMonth(purchase({ date: new Date(2026, 11, 4, 12) }))).toBe('2027-01')
    })

    it('cartão sem dia de fechamento usa o mês da compra', () => {
        expect(purchaseInvoiceMonth(purchase({ card: { hasCredit: true, hasDebit: false, closingDate: null } }))).toBe('2026-12')
    })
})
