import { describe, it, expect } from 'vitest'
import { detectBank, matchExistingCards, suggestCard, type ExistingCard } from '../pluggy-card-suggestion'

const checking = { id: 'cc', name: 'Conta Corrente', type: 'BANK', subtype: 'CHECKING_ACCOUNT', number: '12345-6', bankData: { transferNumber: '260/0001/12345-6' } }
const credit = {
    id: 'cr',
    name: 'ultravioleta-black',
    type: 'CREDIT',
    subtype: 'CREDIT_CARD',
    number: '4321',
    creditData: { creditLimit: 5000, balanceCloseDate: '2026-12-03T00:00:00.000Z', balanceDueDate: '2026-12-10T00:00:00.000Z' },
}

const card = (over: Partial<ExistingCard> = {}): ExistingCard => ({ id: 'c1', bankName: 'nubank', lastDigits: '0000', kind: 'CARD', hasCredit: true, hasDebit: false, ...over })

describe('detectBank', () => {
    it('usa o código do banco de qualquer conta do item', () => {
        expect(detectBank([credit, checking])).toBe('nubank')
    })
    it('código fora da lista é outro banco, mesmo com nome parecido', () => {
        expect(detectBank([{ ...checking, name: 'Conta Inter', bankData: { transferNumber: '336/0001/1-1' } }])).toBe('other')
    })
    it('sem código, procura no nome, sem confundir "internacional" com Inter', () => {
        expect(detectBank([{ id: 'a', type: 'CREDIT', name: 'ITAÚ Click' }])).toBe('itau')
        expect(detectBank([{ id: 'a', type: 'CREDIT', name: 'Visa Internacional' }])).toBe('other')
    })
})

describe('suggestCard', () => {
    it('cartão: nome, final, limite e dias vêm do banco', () => {
        expect(suggestCard(credit, 'nubank')).toEqual({
            name: 'ultravioleta-black', bankName: 'nubank', lastDigits: '4321', kind: 'CARD',
            hasCredit: true, hasDebit: false, limit: 5000, closingDate: 3, dueDate: 10,
        })
    })
    it('a fatura mais recente vale mais que as datas da conta', () => {
        const bills = [{ id: 'b', dueDate: '2026-12-20T00:00:00.000Z', billClosingDate: '2026-12-13T00:00:00.000Z', totalAmount: 1 }]
        expect(suggestCard(credit, 'nubank', bills)).toMatchObject({ closingDate: 13, dueDate: 20 })
    })
    it('o que o banco não informou fica nulo', () => {
        expect(suggestCard({ id: 'x', type: 'CREDIT', name: 'Cartão de Crédito' }, 'nubank')).toMatchObject({
            name: 'Cartão Nubank', lastDigits: null, limit: null, closingDate: null, dueDate: null,
        })
    })
    it('conta corrente e poupança são só débito e levam o nome do banco', () => {
        expect(suggestCard(checking, 'nubank')).toMatchObject({ name: 'Conta Nubank', kind: 'CHECKING', hasCredit: false, hasDebit: true, lastDigits: '3456', limit: null })
        expect(suggestCard({ ...checking, subtype: 'SAVINGS_ACCOUNT' }, 'caixa')).toMatchObject({ name: 'Poupança Caixa', kind: 'SAVINGS' })
    })
})

describe('matchExistingCards', () => {
    const cr = { id: 'cr', suggestion: suggestCard(credit, 'nubank') }
    const cc = { id: 'cc', suggestion: suggestCard(checking, 'nubank') }

    it('mesmo banco e mesmo final', () => {
        const cards = [card({ id: 'outro', lastDigits: '1111' }), card({ id: 'certo', lastDigits: '4321' })]
        expect(matchExistingCards([cr], cards, new Set()).get('cr')).toBe('certo')
    })
    it('único do banco sem final informado', () => {
        expect(matchExistingCards([cr], [card()], new Set()).get('cr')).toBe('c1')
    })
    it('final diferente, outro banco ou lado já ligado: não sugere', () => {
        expect(matchExistingCards([cr], [card({ lastDigits: '9999' })], new Set()).size).toBe(0)
        expect(matchExistingCards([cr], [card({ bankName: 'inter' })], new Set()).size).toBe(0)
        expect(matchExistingCards([cr], [card()], new Set(['c1:CREDIT'])).size).toBe(0)
    })
    it('dois cartões possíveis, ou duas contas para um cartão: não escolhe', () => {
        expect(matchExistingCards([cr], [card(), card({ id: 'c2' })], new Set()).size).toBe(0)
        const other = { id: 'cr2', suggestion: { ...cr.suggestion, lastDigits: '8888' } }
        expect(matchExistingCards([cr, other], [card()], new Set()).size).toBe(0)
    })
    it('cartão combinado serve para a conta e para o crédito', () => {
        const matches = matchExistingCards([cr, cc], [card({ hasDebit: true, lastDigits: '4321' })], new Set())
        expect([...matches.entries()]).toEqual([['cr', 'c1'], ['cc', 'c1']])
    })
})
