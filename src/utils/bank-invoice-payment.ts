// Saída da conta que é o pagamento de uma fatura vinda do banco.
//
// Serve pra sincronização direta registrar o pagamento sem perguntar. Em cartão
// ligado ao banco isso só classifica a saída: quem quita as compras é o banco.

import { monthKey } from './invoice-purchases'

const DAY_MS = 24 * 60 * 60 * 1000
const AMOUNT_TOLERANCE = 0.01
// Paga do fechamento até alguns dias depois do vencimento.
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

// Valor idêntico ao total de UMA fatura fechada, na janela em que ela é paga.
// Duas faturas com o mesmo valor: não arrisca.
export function findInvoicePaidBy(amount: number, date: Date, invoices: BankInvoiceForPayment[]): InvoiceRef | undefined {
    const matches = invoices.filter(
        (i) =>
            i.total > AMOUNT_TOLERANCE &&
            Math.abs(i.total - amount) < AMOUNT_TOLERANCE &&
            date.getTime() >= i.closingDate.getTime() - DAY_MS &&
            date.getTime() <= i.dueDate.getTime() + LATE_PAYMENT_DAYS * DAY_MS,
    )
    return matches.length === 1 ? { cardId: matches[0].cardId, month: monthKey(matches[0].year, matches[0].month) } : undefined
}

// Já se sabe o cartão (o banco escreveu "pagamento de fatura" ou o destino é o
// próprio cartão): a fatura é a próxima a vencer na data do pagamento.
export function invoiceDueAt(cardId: string, date: Date, invoices: BankInvoiceForPayment[]): InvoiceRef | undefined {
    const next = invoices
        .filter((i) => i.cardId === cardId && i.dueDate.getTime() + DAY_MS > date.getTime())
        .sort((a, b) => a.dueDate.getTime() - b.dueDate.getTime())[0]
    return next && { cardId, month: monthKey(next.year, next.month) }
}
