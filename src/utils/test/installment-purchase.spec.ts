import { describe, expect, it } from 'vitest'
import { groupInstallmentPurchases, onePerPurchase, purchaseOf, PurchaseRow, renumberDescription } from '../installment-purchase'

const row = (id: string, description: string, amount: number, extra: Partial<PurchaseRow> = {}): PurchaseRow => ({ id, description, amount, ...extra })

describe('parcelas da mesma compra', () => {
    it('lançadas à mão: pelo vínculo, mesmo com nome igual e a mãe já paga pelo banco', () => {
        const rows = [
            row('tv1', 'Amazon', 100, { installments: 12, currentInstallment: 1, externalId: 'pago-pelo-banco' }),
            row('tv2', 'Amazon', 100, { installments: 12, currentInstallment: 2, parentId: 'tv1' }),
            row('som1', 'Amazon', 100, { installments: 12, currentInstallment: 1 }),
            row('som2', 'Amazon', 100, { installments: 12, currentInstallment: 2, parentId: 'som1' }),
        ]
        expect([...groupInstallmentPurchases(rows).values()]).toEqual(['tv1', 'tv1', 'som1', 'som1'])
    })

    it('do banco: loja, número de parcelas e valor (com centavos de folga)', () => {
        const bank = (id: string, text: string, amount: number) => row(id, 'Nome que a pessoa deu', amount, { originalDescription: text, externalId: id })
        const map = groupInstallmentPurchases([
            bank('a', 'GOL LINHAS PARC 01/03 SAO PAULO', 160.97),
            bank('b', 'GOL LINHAS PARC 02/03 SAO PAULO', 160.96),
            bank('c', 'GOL LINHAS PARC 02/03 SAO PAULO', 90),
            bank('d', 'GOL LINHAS PARC 02/05 SAO PAULO', 160.97),
            bank('e', 'GOL LINHAS SAO PAULO', 160.97),
        ])
        expect(map.get('a')).toBe(map.get('b'))
        expect(new Set([map.get('a'), map.get('c'), map.get('d')]).size).toBe(3)
        expect(map.has('e')).toBe(false)
    })

    it('de extrato importado: usa os campos quando o texto termina em 03/12', () => {
        const map = groupInstallmentPurchases([
            row('a', 'Loja X', 50, { originalDescription: 'LOJA X 03/12', externalId: 'a', installments: 12, currentInstallment: 3 }),
            row('b', 'Loja X', 50, { originalDescription: 'LOJA X 04/12', externalId: 'b', installments: 12, currentInstallment: 4 }),
        ])
        expect(map.get('a')).toBeTruthy()
        expect(map.get('a')).toBe(map.get('b'))
    })

    it('recorrência não é parcela', () => {
        expect(groupInstallmentPurchases([row('n', 'Netflix', 40), row('n2', 'Netflix', 40, { parentId: 'n' })]).size).toBe(0)
    })

    it('uma linha por compra, na ordem recebida', () => {
        const rows = [
            row('p2', 'TV', 10, { installments: 3, parentId: 'p1' }),
            row('p1', 'TV', 10, { installments: 3 }),
            row('x', 'Padaria', 10),
        ]
        expect(onePerPurchase(rows).map((r) => [r.id, r.fromInstallments])).toEqual([['p2', true], ['x', false]])
    })
})

describe('purchaseOf', () => {
    const bank = (id: string, n: number, amount = 160.97, base = 'LOJA X') => ({ id, externalId: id, description: `${base} PARC 0${n}/03`, amount })

    it('junta as do banco pela loja, total e valor, com folga de centavos', () => {
        const rows = purchaseOf(bank('b', 2, 160.96), [bank('a', 1), bank('b', 2, 160.96), bank('c', 3), bank('d', 3, 90), bank('e', 1, 160.97, 'LOJA Y')])
        expect(rows?.map((r) => r.id)).toEqual(['b', 'a', 'c'])
    })

    it('número repetido são duas compras iguais: não junta', () => {
        expect(purchaseOf(bank('a', 1), [bank('a', 1), bank('b', 2), bank('c', 2)])).toBeNull()
    })

    it('sozinha ou à vista não tem série', () => {
        expect(purchaseOf(bank('a', 1), [])).toBeNull()
        expect(purchaseOf({ id: 'x', description: 'Padaria', amount: 10 }, [bank('a', 1)])).toBeNull()
    })
})

describe('renumberDescription', () => {
    it('troca só o número da parcela, mantendo os zeros', () => {
        expect(renumberDescription('TV PARC 03/12', { current: 3, total: 12 }, 4)).toBe('TV PARC 04/12')
        expect(renumberDescription('TV (3/12)', { current: 3, total: 12 }, 11)).toBe('TV (11/12)')
        expect(renumberDescription('Quarto 13/12', { current: 3, total: 12 }, 4)).toBe('Quarto 13/12')
        expect(renumberDescription('Televisão', { current: 3, total: 12 }, 4)).toBe('Televisão')
    })
})
