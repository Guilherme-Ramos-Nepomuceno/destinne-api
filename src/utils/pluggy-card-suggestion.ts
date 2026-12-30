// Conta da Pluggy → cadastro de cartão/conta já preenchido. Só sugere: a
// pessoa confere no formulário antes de salvar. O que o banco não informou
// fica nulo, para a tela pedir só isso.
import { BankBill, bankDateToLocal, latestBillDays } from './pluggy-bills'

export interface CardSuggestion {
    name: string
    bankName: string // chave do app; 'other' quando não reconhecido
    lastDigits: string | null
    kind: 'CARD' | 'CHECKING' | 'SAVINGS'
    hasCredit: boolean
    hasDebit: boolean
    limit: number | null
    closingDate: number | null
    dueDate: number | null
}

export interface SuggestionAccount {
    id: string
    name?: string | null
    marketingName?: string | null
    number?: string | null
    type: string
    subtype?: string | null
    bankData?: { transferNumber?: string | null } | null
    creditData?: {
        creditLimit?: number | null
        balanceCloseDate?: Date | string | null
        balanceDueDate?: Date | string | null
    } | null
}

export interface ExistingCard {
    id: string
    bankName: string
    lastDigits: string
    kind: string
    hasCredit: boolean
    hasDebit: boolean
}

const BANKS: Array<{ key: string; label: string; code: string | null; pattern: RegExp }> = [
    { key: 'nubank', label: 'Nubank', code: '260', pattern: /\b(nubank|nu pagamentos|nu financeira)\b/ },
    { key: 'inter', label: 'Inter', code: '077', pattern: /\binter\b/ },
    { key: 'itau', label: 'Itaú', code: '341', pattern: /\b(itau|itaucard)\b/ },
    { key: 'bradesco', label: 'Bradesco', code: '237', pattern: /\bbradesco\b/ },
    { key: 'santander', label: 'Santander', code: '033', pattern: /\bsantander\b/ },
    { key: 'caixa', label: 'Caixa', code: '104', pattern: /\bcaixa( economica)?\b/ },
    { key: 'bb', label: 'Banco do Brasil', code: '001', pattern: /\b(banco do brasil|ourocard)\b/ },
    { key: 'alelo', label: 'Alelo', code: null, pattern: /\balelo\b/ },
]

const NAME_MAX = 40
// Nome que não diz qual cartão é ("Cartão de crédito", "CREDIT_CARD", "1234").
const GENERIC_NAME = /^(cartao|cartao de credito|credito|credit card|conta|conta corrente|[\d\s*.x-]*)$/

const normalize = (text: string) => text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/_/g, ' ').trim()

// Um item é um banco só, mas o conector é sempre o MeuPluggy: o banco sai do
// código no número de transferência ("260/0001/12345-6") de qualquer conta do
// item (o cartão não tem esse número) e, sem ele, do nome das contas.
export function detectBank(accounts: SuggestionAccount[]): string {
    for (const account of accounts) {
        const code = account.bankData?.transferNumber?.match(/^\s*(\d{3})\//)?.[1]
        if (!code) continue
        // Código de banco fora da lista: é outro banco, o nome não muda isso.
        return BANKS.find((b) => b.code === code)?.key ?? 'other'
    }
    const text = normalize(accounts.map((a) => `${a.name ?? ''} ${a.marketingName ?? ''}`).join(' | '))
    return BANKS.find((b) => b.pattern.test(text))?.key ?? 'other'
}

function lastFourDigits(number?: string | null): string | null {
    const digits = (number ?? '').replace(/\D/g, '')
    return digits.length >= 4 ? digits.slice(-4) : null
}

function suggestName(account: SuggestionAccount, bankName: string, kind: CardSuggestion['kind']): string {
    const label = BANKS.find((b) => b.key === bankName)?.label
    const given = [account.marketingName, account.name].map((n) => n?.trim()).find((n) => n && !GENERIC_NAME.test(normalize(n)))
    if (kind === 'CARD') return (given ?? (label ? `Cartão ${label}` : 'Cartão de crédito')).slice(0, NAME_MAX)
    const noun = kind === 'SAVINGS' ? 'Poupança' : 'Conta'
    return (label ? `${noun} ${label}` : (given ?? (kind === 'SAVINGS' ? 'Poupança' : 'Conta corrente'))).slice(0, NAME_MAX)
}

const dayOf = (value?: Date | string | null) => (value ? bankDateToLocal(value).getDate() : null)

export function suggestCard(account: SuggestionAccount, bankName: string, bills: BankBill[] = []): CardSuggestion {
    const isCredit = account.type === 'CREDIT'
    const kind = isCredit ? 'CARD' : account.subtype === 'SAVINGS_ACCOUNT' ? 'SAVINGS' : 'CHECKING'
    const credit = isCredit ? account.creditData : null
    // Mesma regra do sync, que grava esses dias no cartão ao ligar a conta.
    const days = isCredit ? latestBillDays(bills) : null
    return {
        name: suggestName(account, bankName, kind),
        bankName,
        lastDigits: lastFourDigits(account.number),
        kind,
        hasCredit: isCredit,
        hasDebit: !isCredit,
        limit: credit?.creditLimit ?? null,
        closingDate: days?.closingDay ?? dayOf(credit?.balanceCloseDate),
        dueDate: days?.dueDay ?? dayOf(credit?.balanceDueDate),
    }
}

// Cartão que a pessoa já tem no app e parece ser essa conta. Um lado
// (crédito/débito) de um cartão só vale para uma conta: `takenSides` são os já
// ligados, no formato `cardId:CREDIT`.
export function matchExistingCards(
    accounts: Array<{ id: string; suggestion: CardSuggestion }>,
    cards: ExistingCard[],
    takenSides: ReadonlySet<string>,
): Map<string, string> {
    const taken = new Set(takenSides)
    const matches = new Map<string, string>()
    const sideOf = (s: CardSuggestion) => (s.hasCredit ? 'CREDIT' : 'DEBIT')
    const candidatesFor = (s: CardSuggestion) =>
        cards.filter((c) => c.bankName === s.bankName && (s.hasCredit ? c.hasCredit : c.hasDebit) && !taken.has(`${c.id}:${sideOf(s)}`))
    const claim = (accountId: string, card: ExistingCard, s: CardSuggestion) => {
        matches.set(accountId, card.id)
        taken.add(`${card.id}:${sideOf(s)}`)
    }

    // 1º: mesmo banco e mesmo final.
    for (const { id, suggestion } of accounts) {
        const same = candidatesFor(suggestion).filter((c) => c.lastDigits === suggestion.lastDigits)
        if (same.length === 1) claim(id, same[0], suggestion)
    }
    // 2º: é o único do banco nos dois lados, e os finais não se contradizem. O
    // final de um cartão de débito não é o da conta, então ali não conta.
    for (const { id, suggestion } of accounts) {
        if (matches.has(id) || suggestion.bankName === 'other') continue
        const rivals = accounts.filter((a) => !matches.has(a.id) && a.suggestion.kind === suggestion.kind)
        const candidates = candidatesFor(suggestion).filter((c) => suggestion.kind === 'CARD' || c.kind === suggestion.kind || c.kind === 'CARD')
        if (rivals.length !== 1 || candidates.length !== 1) continue
        const [card] = candidates
        const comparable = suggestion.kind === 'CARD' || card.kind !== 'CARD'
        const contradicts = comparable && !!suggestion.lastDigits && card.lastDigits !== '0000' && card.lastDigits !== suggestion.lastDigits
        if (!contradicts) claim(id, card, suggestion)
    }
    return matches
}
