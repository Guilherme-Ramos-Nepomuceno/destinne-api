// Saída da conta que é o pagamento de uma fatura vinda do banco.
//
// Serve pra sincronização direta registrar o pagamento sem perguntar. Em cartão
// ligado ao banco isso só classifica a saída: quem quita as compras é o banco.

import { monthKey } from './invoice-purchases'

const DAY_MS = 24 * 60 * 60 * 1000
const AMOUNT_TOLERANCE = 0.01
const LATE_PAYMENT_DAYS = 10

export interface BankInvoiceForPayment {
    cardId: string
    year: number
    month: number
    closingDate: Date
    dueDate: Date
    total: number
}

export interface CardPayment {
    cardId: string
    amount: number
    date: Date
}

// A saída da conta e a entrada no cartão são o mesmo pagamento.
export function isSameCardPayment(a: CardPayment, b: CardPayment): boolean {
    return a.cardId === b.cardId && Math.abs(a.amount - b.amount) < AMOUNT_TOLERANCE && Math.abs(a.date.getTime() - b.date.getTime()) <= 3 * DAY_MS
}

export interface InvoiceRef {
    cardId: string
    month: string
}

// Do fechamento até alguns dias depois do vencimento.
export function invoicePaymentWindow(invoice: Pick<BankInvoiceForPayment, 'closingDate' | 'dueDate'>): { from: Date; to: Date } {
    return { from: new Date(invoice.closingDate.getTime() - DAY_MS), to: new Date(invoice.dueDate.getTime() + LATE_PAYMENT_DAYS * DAY_MS) }
}

// Valor idêntico ao da fatura, na janela em que ela é paga.
export function couldPayInvoice(amount: number, date: Date, invoice: BankInvoiceForPayment): boolean {
    const { from, to } = invoicePaymentWindow(invoice)
    return invoice.total > AMOUNT_TOLERANCE && Math.abs(invoice.total - amount) < AMOUNT_TOLERANCE && date >= from && date <= to
}

// A fatura cujo total é este valor, se for UMA só.
// Duas faturas com o mesmo valor: não arrisca.
export function findInvoicePaidBy(amount: number, date: Date, invoices: BankInvoiceForPayment[]): BankInvoiceForPayment | undefined {
    const matches = invoices.filter((i) => couldPayInvoice(amount, date, i))
    return matches.length === 1 ? matches[0] : undefined
}

export function invoiceRef(invoice: BankInvoiceForPayment): InvoiceRef {
    return { cardId: invoice.cardId, month: monthKey(invoice.year, invoice.month) }
}

// Já se sabe o cartão (o banco escreveu "pagamento de fatura" ou o destino é o
// próprio cartão): a fatura é a próxima a vencer na data do pagamento.
export function invoiceDueAt(cardId: string, date: Date, invoices: BankInvoiceForPayment[]): InvoiceRef | undefined {
    const next = invoices
        .filter((i) => i.cardId === cardId && i.dueDate.getTime() + DAY_MS > date.getTime())
        .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())[0]
    return next && invoiceRef(next)
}
