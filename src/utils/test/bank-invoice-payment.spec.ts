import { describe, it, expect } from 'vitest'
import { findInvoicePaidBy, invoiceDueAt, isSameCardPayment } from '../bank-invoice-payment'

const invoice = (month: number, total: number, cardId = 'card-1') => ({
    cardId, year: 2026, month, closingDate: new Date(2026, month - 1, 4), dueDate: new Date(2026, month - 1, 16), total,
})

describe('findInvoicePaidBy', () => {
    it('acha a fatura fechada com o mesmo valor, do fechamento a 10 dias depois do vencimento', () => {
        const invoices = [invoice(11, 500), invoice(12, 900)]
        expect(findInvoicePaidBy(900, new Date(2026, 11, 5, 12), invoices)).toEqual({ cardId: 'card-1', month: '2026-12' })
        expect(findInvoicePaidBy(900, new Date(2026, 11, 28, 12), invoices)).toBeUndefined()
        expect(findInvoicePaidBy(900, new Date(2026, 10, 20, 12), invoices)).toBeUndefined()
    })

    it('valor em duas faturas ou fatura zerada: não arrisca', () => {
        const date = new Date(2026, 11, 5, 12)
        expect(findInvoicePaidBy(900, date, [invoice(12, 900), invoice(12, 900, 'card-2')])).toBeUndefined()
        expect(findInvoicePaidBy(0, date, [invoice(12, 0)])).toBeUndefined()
    })
})

describe('invoiceDueAt', () => {
    it('é a próxima a vencer do cartão, contando o dia do vencimento', () => {
        const invoices = [invoice(12, 900), invoice(11, 500), invoice(11, 70, 'card-2')]
        expect(invoiceDueAt('card-1', new Date(2026, 10, 16, 20), invoices)?.month).toBe('2026-11')
        expect(invoiceDueAt('card-1', new Date(2026, 10, 18), invoices)?.month).toBe('2026-12')
        expect(invoiceDueAt('card-1', new Date(2026, 11, 20), invoices)).toBeUndefined()
    })
})

describe('isSameCardPayment', () => {
    const payment = { cardId: 'card-1', amount: 900, date: new Date(2026, 11, 5) }
    it('mesmo cartão, valor e até 3 dias', () => {
        expect(isSameCardPayment(payment, { ...payment, date: new Date(2026, 11, 7) })).toBe(true)
        expect(isSameCardPayment(payment, { ...payment, date: new Date(2026, 11, 10) })).toBe(false)
        expect(isSameCardPayment(payment, { ...payment, amount: 901 })).toBe(false)
        expect(isSameCardPayment(payment, { ...payment, cardId: 'card-2' })).toBe(false)
    })
})
