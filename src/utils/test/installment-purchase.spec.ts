import { describe, expect, it } from 'vitest'
import { groupInstallmentPurchases, onePerPurchase, PurchaseRow } from '../installment-purchase'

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
