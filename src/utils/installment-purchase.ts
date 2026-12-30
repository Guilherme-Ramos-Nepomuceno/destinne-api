// Quais parcelas são da mesma compra. Lançada à mão, a 1ª parcela é a mãe das
// outras (parentId). Vinda do banco ou de extrato não há vínculo: vale o mesmo
// critério da parcela prevista (ADR-029): loja, número de parcelas e valor com
// até R$ 0,10 de diferença. O nome sozinho juntaria duas compras da mesma loja.

import { parseCardInstallment, SERIES_AMOUNT_TOLERANCE } from './card-installments'
import { extractInstallmentInfo } from './installment-parser'
import { normalizeName } from './category-groups'

export interface PurchaseRow {
    id: string
    parentId?: string | null
    externalId?: string | null
    installments?: number | null
    currentInstallment?: number | null
    description: string
    originalDescription?: string | null
    amount: number
}

export interface InstallmentMark {
    base: string
    current: number | null
    total: number
}

// Parcela pelo texto do banco ("PARC 06/09") ou pelos campos da importação.
export function installmentMark(row: PurchaseRow): InstallmentMark | null {
    const text = row.originalDescription ?? row.description
    const parsed = parseCardInstallment(text)
    if (parsed) return parsed
    if (!row.installments || row.installments <= 1) return null
    const base = normalizeName(extractInstallmentInfo(text)?.cleanDescription ?? text)
    return base ? { base, current: row.currentInstallment ?? null, total: row.installments } : null
}

// id da linha → chave da compra. Linha que não é parcela fica de fora.
export function groupInstallmentPurchases(rows: PurchaseRow[]): Map<string, string> {
    const isParcel = (r: PurchaseRow) => !!r.installments && r.installments > 1
    const heads = new Set(rows.filter((r) => isParcel(r) && r.parentId).map((r) => r.parentId!))
    const result = new Map<string, string>()
    const byText = new Map<string, Array<{ amount: number; key: string }>>()

    for (const row of rows) {
        if (isParcel(row) && row.parentId) {
            result.set(row.id, row.parentId)
            continue
        }
        // A mãe pode ter externalId: conta das pendências paga pelo banco.
        if (heads.has(row.id) || (isParcel(row) && !row.externalId)) {
            result.set(row.id, row.id)
            continue
        }
        const mark = installmentMark(row)
        if (!mark) continue
        const textKey = `${mark.base}|${mark.total}`
        const series = byText.get(textKey) ?? []
        let found = series.find((s) => Math.abs(s.amount - row.amount) <= SERIES_AMOUNT_TOLERANCE + 1e-9)
        if (!found) {
            found = { amount: row.amount, key: `${textKey}|${row.amount.toFixed(2)}` }
            series.push(found)
            byText.set(textKey, series)
        }
        result.set(row.id, found.key)
    }
    return result
}

// Uma linha por compra: as parcelas viram a primeira que aparece na lista.
export function onePerPurchase<T extends PurchaseRow>(rows: T[]): Array<T & { fromInstallments: boolean }> {
    const purchases = groupInstallmentPurchases(rows)
    const seen = new Set<string>()
    const result: Array<T & { fromInstallments: boolean }> = []
    for (const row of rows) {
        const key = purchases.get(row.id)
        if (key) {
            if (seen.has(key)) continue
            seen.add(key)
        }
        result.push({ ...row, fromInstallments: !!key })
    }
    return result
}

// Número da parcela na linha: pelos campos ou pelo texto do banco.
export function installmentNumber(row: PurchaseRow): { current: number; total: number } | null {
    if (row.installments && row.installments > 1 && row.currentInstallment) return { current: row.currentInstallment, total: row.installments }
    const mark = installmentMark(row)
    return mark?.current ? { current: mark.current, total: mark.total } : null
}

// As linhas da mesma compra de `current`, com ela junto. null quando não é
// parcela, está sozinha, ou quando o mesmo número aparece duas vezes: são duas
// compras iguais que o texto do banco não separa, e editar juntas seria chute.
export function purchaseOf<T extends PurchaseRow>(current: T, candidates: T[]): T[] | null {
    // Ela primeiro: a folga de centavos vale em volta do valor dela.
    const rows = [current, ...candidates.filter((c) => c.id !== current.id)]
    const purchases = groupInstallmentPurchases(rows)
    const key = purchases.get(current.id)
    if (!key) return null
    const same = rows.filter((r) => purchases.get(r.id) === key)
    if (same.length < 2) return null
    const linked = same.some((r) => r.parentId)
    const numbers = same.map((r) => installmentNumber(r)?.current)
    if (!linked && new Set(numbers).size !== numbers.length) return null
    return same
}

// Nome novo com o número da parcela dentro ("TV 03/12"): cada uma fica com o seu.
export function renumberDescription(description: string, from: { current: number; total: number }, to: number): string {
    const pattern = new RegExp(`(^|\\D)(0?${from.current})(\\s*(?:/|de)\\s*0?${from.total})(?!\\d)`, 'i')
    return description.replace(pattern, (_, before: string, number: string, rest: string) => `${before}${String(to).padStart(number.length, '0')}${rest}`)
}
