// Quais lançamentos pendentes são compras de uma fatura, e de qual fatura.
//
// Dar baixa numa fatura não pode alcançar o que não é dela: num cartão
// combinado (crédito + débito), a conta recorrente paga pelo débito está no
// MESMO cardId, e a compra feita depois do fechamento já é da fatura seguinte
// mesmo tendo data no mesmo mês.

export interface InvoicePurchaseCandidate {
    type: string
    date: Date | string
    paymentMethod?: 'CREDIT' | 'DEBIT' | null
    card?: { hasCredit: boolean; hasDebit: boolean; closingDate?: number | null } | null
    invoice?: { year: number; month: number } | null
}

// Cartão combinado sem o lado informado: não dá pra saber, então não é fatura.
export function isInvoicePurchase(t: InvoicePurchaseCandidate): boolean {
    if (t.type !== 'EXPENSE' || !t.card?.hasCredit) return false
    return t.paymentMethod === 'CREDIT' || (!t.paymentMethod && !t.card.hasDebit)
}

// "YYYY-MM" da fatura (o mês em que ela fecha). Lançamento antigo, sem fatura
// atribuída, cai pelo dia de fechamento do cartão — igual à tela de faturas.
export function purchaseInvoiceMonth(t: InvoicePurchaseCandidate): string {
    if (t.invoice) return monthKey(t.invoice.year, t.invoice.month)
    const date = new Date(t.date)
    const closingDay = t.card?.closingDate
    const next = closingDay && date.getDate() >= closingDay ? 1 : 0
    const closing = new Date(date.getFullYear(), date.getMonth() + next, 1)
    return monthKey(closing.getFullYear(), closing.getMonth() + 1)
}

export function monthKey(year: number, month: number): string {
    return `${year}-${String(month).padStart(2, '0')}`
}
