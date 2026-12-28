import { describe, it, expect, vi, beforeEach } from 'vitest'
import { buildReadTools, ReadToolServices } from '../tools/read-tools'
import { buildWriteTools, WriteToolServices } from '../tools/write-tools'
import { isoDate, monthsEndingAt, normalizeText, RangeInput, resolvePeriod, resolveRange } from '../tools/format'
import { ReadTool, ToolContext, WriteTool } from '../types'
import { DEFAULT_GENERIC_TERMS } from '../../utils/generic-terms'

const ctx: ToolContext = {
    accountId: 'acc-1',
    baseUserId: 'user-1',
    now: new Date(2026, 10, 30, 10),
    monthStartDay: 1,
    firstDayOfWeek: 0,
    currentPeriod: { year: 2026, month: 11 },
}

const categories = [
    { id: 'cat-merc', name: 'Mercado', type: 'EXPENSE' },
    { id: 'cat-sal', name: 'Salário', type: 'INCOME' },
] as any[]

const cards = [
    { id: 'card-nu', name: 'Nubank', bankName: 'nubank', kind: 'CARD', hasCredit: true, hasDebit: false, calculatedBalance: 0, limit: 5000, openInvoice: null },
    { id: 'card-cc', name: 'Conta Itaú', bankName: 'itau', kind: 'CHECKING', hasCredit: false, hasDebit: true, calculatedBalance: 1234.5, limit: null, openInvoice: null },
] as any[]

const tx = (id: string, over: Record<string, unknown> = {}) => ({
    id,
    userId: 'acc-1',
    description: 'Compra',
    originalDescription: null,
    amount: 10,
    type: 'EXPENSE',
    status: 'PAID',
    date: new Date(2026, 10, 10, 12),
    categoryId: 'cat-merc',
    category: categories[0],
    cardId: null,
    card: null,
    installments: null,
    currentInstallment: null,
    ...over,
})

describe('format', () => {
    it('resolve o período com padrão no mês financeiro atual', () => {
        expect(resolvePeriod(ctx, {})).toEqual({ year: 2026, month: 11 })
        expect(resolvePeriod(ctx, { mes: 3 })).toEqual({ year: 2026, month: 3 })
        expect(resolvePeriod(ctx, { ano: 2025, mes: 12 })).toEqual({ year: 2025, month: 12 })
    })

    it('volta meses atravessando o ano', () => {
        expect(monthsEndingAt(2026, 2, 3)).toEqual([
            { year: 2025, month: 12 },
            { year: 2026, month: 1 },
            { year: 2026, month: 2 },
        ])
    })

    it('normaliza texto sem acento e caixa', () => {
        expect(normalizeText('  PADARIA São João ')).toBe('padaria sao joao')
    })
})

describe('resolveRange', () => {
    // Quarta, 16/12/2026.
    const wed: ToolContext = { ...ctx, now: new Date('2026-12-16T15:00:00.000Z'), currentPeriod: { year: 2026, month: 12 } }
    const days = (input: RangeInput, c = wed) => {
        const range = resolveRange(c, input)
        return [isoDate(range.start), isoDate(range.end)]
    }

    it('cada nome vira as datas certas', () => {
        expect(days({ periodo: 'hoje' })).toEqual(['2026-12-16', '2026-12-16'])
        expect(days({ periodo: 'ontem' })).toEqual(['2026-12-15', '2026-12-15'])
        expect(days({ periodo: 'esta_semana' })).toEqual(['2026-12-13', '2026-12-19'])
        expect(days({ periodo: 'semana_passada' })).toEqual(['2026-12-06', '2026-12-12'])
        expect(days({ periodo: 'ultimos_7_dias' })).toEqual(['2026-12-10', '2026-12-16'])
        expect(days({ periodo: 'ultimos_30_dias' })).toEqual(['2026-11-17', '2026-12-16'])
        expect(days({ periodo: 'mes_passado' })).toEqual(['2026-11-01', '2026-11-30'])
        expect(days({ periodo: 'este_ano' })).toEqual(['2026-01-01', '2026-12-31'])
        expect(days({})).toEqual(['2026-12-01', '2026-12-31'])
    })

    it('respeita o início da semana e do mês da pessoa', () => {
        expect(days({ periodo: 'esta_semana' }, { ...wed, firstDayOfWeek: 1 })).toEqual(['2026-12-14', '2026-12-20'])
        expect(days({ periodo: 'este_mes' }, { ...wed, monthStartDay: 5 })).toEqual(['2026-12-05', '2027-01-04'])
    })

    it('intervalo exato inclui os dois dias; meses voltam no tempo', () => {
        expect(days({ data_inicio: '2026-12-03', data_fim: '2026-12-09' })).toEqual(['2026-12-03', '2026-12-09'])
        expect(days({ data_inicio: '2026-12-10' })).toEqual(['2026-12-10', '2026-12-16'])
        expect(days({ mes: 10 })).toEqual(['2026-10-01', '2026-10-31'])
        expect(days({ quantidade_de_meses: 3 })).toEqual(['2026-10-01', '2026-12-31'])
        // Em janeiro, "dezembro" é o que passou.
        expect(resolvePeriod({ ...wed, currentPeriod: { year: 2027, month: 1 } }, { mes: 12 })).toEqual({ year: 2026, month: 12 })
        // Em dezembro, "janeiro" é o que vem.
        expect(resolvePeriod(wed, { mes: 1 })).toEqual({ year: 2027, month: 1 })
        expect(resolvePeriod(wed, { mes: 2 })).toEqual({ year: 2026, month: 2 })
    })

    it('pedido ambíguo ou impossível dá erro em vez de cair no mês', () => {
        expect(() => days({ periodo: 'hoje', mes: 3 })).toThrow(/um jeito só/)
        expect(() => days({ data_fim: '2026-12-09' })).toThrow(/Falta data_inicio/)
        expect(() => days({ data_inicio: '2026-02-30', data_fim: '2026-03-01' })).toThrow(/inválida/)
        expect(() => days({ data_inicio: '2026-12-09', data_fim: '2026-12-03' })).toThrow(/depois/)
        expect(() => days({ ano: 2025 })).toThrow(/mês/)
    })
})

describe('tools de leitura', () => {
    let services: ReadToolServices
    let tools: Map<string, ReadTool>

    beforeEach(() => {
        services = {
            stats: {
                getTransactionsBetween: vi.fn(),
                getMonthData: vi.fn().mockResolvedValue({
                    month: '2026-11', income: 5000, expense: 3210.456, balance: 1789.544, transactionCount: 42,
                    pendingInvoiceTotal: 800, pendingInvoiceByCard: [{ cardId: 'card-nu', name: 'Nubank', bankName: 'nubank', total: 800 }],
                    cardlessPendingTotal: 1500,
                    cardlessPending: [{ id: 'p1', description: 'Aluguel', amount: 1500, date: '2026-11-05T12:00:00.000Z', categoryName: 'Casa', installments: null, currentInstallment: null, recurrence: 'MONTHLY' }],
                }),
                getTotalBalance: vi.fn().mockResolvedValue({ checkingBalance: 1234.5, totalBalance: 9000, totalSavings: 7765.5, income: 0, expense: 0 }),
                getCardInvoices: vi.fn(),
                getCategoryBreakdown: vi.fn().mockResolvedValue({
                    categories: [{ categoryId: 'cat-merc', name: 'Mercado', type: 'EXPENSE', total: 900, count: 9, percentageOfTotal: 28.0373 }],
                    spendingGoal: 0,
                }),
            },
            categories: { findAll: vi.fn().mockResolvedValue(categories) },
            cards: { findAll: vi.fn().mockResolvedValue(cards) },
            plans: { getPlan: vi.fn(), getWeek: vi.fn(), getClosingSummary: vi.fn() },
            goals: { findAll: vi.fn().mockResolvedValue([{ id: 'g1', name: 'Viagem', targetAmount: 10000, currentAmount: 2500, deadline: new Date(2027, 5, 1) }]) },
            savings: { findAll: vi.fn().mockResolvedValue([{ id: 's1', name: 'Emergência', currentAmount: 7765.5, targetAmount: 0, isCasal: false }]) },
            inbox: { getInbox: vi.fn() },
            rules: { list: vi.fn().mockResolvedValue([]), suggestions: vi.fn().mockResolvedValue([]), getGenericTerms: vi.fn().mockResolvedValue({ terms: DEFAULT_GENERIC_TERMS }) },
            transactions: { findAll: vi.fn() },
        } as unknown as ReadToolServices
        tools = new Map(buildReadTools(services).map((t) => [t.name, t]))
    })

    it('todas as tools são de leitura e com nomes únicos', () => {
        const list = buildReadTools(services)
        expect(list.every((t) => t.kind === 'read')).toBe(true)
        expect(new Set(list.map((t) => t.name)).size).toBe(list.length)
    })

    it('resumo_do_mes usa a conta ativa e arredonda os valores', async () => {
        const result: any = await tools.get('resumo_do_mes')!.run(ctx, {})
        expect(services.stats.getMonthData).toHaveBeenCalledWith('acc-1', 2026, 11)
        expect(result.despesas_pagas).toBe(3210.46)
        expect(result.pendencias_sem_cartao[0]).toMatchObject({ descricao: 'Aluguel', recorrente: true, data: '2026-11-05' })
        expect(result.total_guardado).toBe(7765.5)
    })

    it('gastos_por_categoria traduz o tipo e arredonda o percentual', async () => {
        const result: any = await tools.get('gastos_por_categoria')!.run(ctx, { mes: 10 })
        expect(services.stats.getCategoryBreakdown).toHaveBeenCalledWith('acc-1', 2026, 10)
        expect(result.categorias[0]).toMatchObject({ categoria: 'Mercado', tipo: 'despesa', percentual_das_despesas: 28 })
    })

    it('buscar_lancamentos filtra por texto sem acento, soma tudo e limita a lista', async () => {
        ;(services.stats.getTransactionsBetween as any).mockResolvedValue([
            tx('a', { description: 'PADARIA SÃO JOÃO', amount: 12.5, date: new Date(2026, 10, 3, 12) }),
            tx('b', { description: 'Padaria Central', amount: 7.5, date: new Date(2026, 10, 20, 12), card: cards[0], cardId: 'card-nu' }),
            tx('c', { description: 'Mercado', amount: 300 }),
            tx('d', { description: 'Padaria cancelada', status: 'CANCELLED', amount: 99 }),
            tx('e', { description: 'padaria antiga', amount: 5, date: new Date(2026, 9, 2, 12) }),
        ])
        const result: any = await tools.get('buscar_lancamentos')!.run(ctx, { texto: 'padaria', quantidade_de_meses: 2, limite: 2 })

        expect(services.stats.getTransactionsBetween).toHaveBeenCalledWith('acc-1', new Date(2026, 9, 1), new Date(2026, 10, 30, 23, 59, 59, 999))
        expect(result).toMatchObject({ encontrados: 3, mostrando: 2, soma: { despesas: { total: 25 } } })
        expect(result.lancamentos.map((l: any) => l.id)).toEqual(['b', 'a'])
        expect(result.lancamentos[0]).toMatchObject({ cartao: 'Nubank', categoria: 'Mercado', status: 'pago' })
        expect(result.lancamentos[1]).not.toHaveProperty('cartao')

        const biggest: any = await tools.get('buscar_lancamentos')!.run(ctx, { ordenar_por: 'maiores', limite: 1 })
        expect(biggest.lancamentos[0].id).toBe('c')
    })

    describe('somar_lancamentos', () => {
        const refund = { id: 'cat-est', name: 'Estorno', type: 'INCOME', isRefund: true }
        const invoicePayment = { id: 'cat-fat', name: 'Pagamento de fatura', type: 'EXPENSE', excludedFromTotals: true }
        const run = (input: any) => tools.get('somar_lancamentos')!.run(ctx, input) as Promise<any>

        beforeEach(() => {
            ;(services.stats.getTransactionsBetween as any).mockResolvedValue([
                tx('a', { amount: 100 }),
                tx('b', { amount: 40, status: 'PENDING', card: cards[0], cardId: 'card-nu', date: new Date(2026, 10, 12, 12) }),
                tx('c', { amount: 30, type: 'INCOME', categoryId: 'cat-est', category: refund, refundCategoryId: 'cat-merc', refundCategory: categories[0] }),
                tx('d', { amount: 500, categoryId: 'cat-fat', category: invoicePayment }),
                tx('e', { amount: 5000, type: 'INCOME', categoryId: 'cat-sal', category: categories[1] }),
                tx('f', { amount: 9, categoryId: null, category: null }),
                tx('g', { amount: 77, status: 'CANCELLED' }),
            ])
        })

        it('soma como as telas: estorno desconta, fatura fica fora, pendente separado', async () => {
            const result = await run({})
            expect(result.despesas).toEqual({ total: 119, pago: 79, pendente: 40, quantidade: 4 })
            expect(result.receitas).toMatchObject({ total: 5000, pendente: 0 })
            expect(result.fora_da_soma).toMatchObject({ quantidade: 1, total: 500 })
            expect(result).not.toHaveProperty('lancamentos')
        })

        it('os grupos fecham com o total', async () => {
            const result = await run({ tipo: 'despesa', agrupar_por: 'categoria' })
            expect(result.grupos).toEqual([
                { categoria: 'Mercado', despesas: 110, receitas: 0, quantidade: 3 },
                { categoria: 'Sem categoria', despesas: 9, receitas: 0, quantidade: 1 },
            ])
            const byDay = await run({ agrupar_por: 'dia' })
            expect(byDay.grupos.map((g: any) => g.dia)).toEqual(['2026-11-10', '2026-11-12'])
        })

        it('categoria e cartão pelo nome; nome errado volta com as opções', async () => {
            expect((await run({ categoria: 'mercado' })).despesas.total).toBe(110)
            expect((await run({ categoria: 'sem categoria' })).despesas.total).toBe(9)
            expect((await run({ cartao: 'nubank' })).despesas.total).toBe(40)
            await expect(run({ categoria: 'Viagem' })).rejects.toThrow(/Não achei a categoria "Viagem".*Mercado, Salário/)
        })

        it('parâmetro que não existe é recusado, não ignorado', () => {
            const { input } = tools.get('somar_lancamentos')!
            expect(input.safeParse({ semana: 2 }).success).toBe(false)
            expect(input.safeParse({ periodo: 'esta_semana', agrupar_por: 'dia' }).success).toBe(true)
        })
    })

    it('plano_do_mes recusa mês além do próximo', async () => {
        const result: any = await tools.get('plano_do_mes')!.run(ctx, { ano: 2027, mes: 3 })
        expect(result.erro).toBeDefined()
        expect(services.plans.getPlan).not.toHaveBeenCalled()
    })

    it('objetivos_e_reservas calcula quanto falta', async () => {
        const result: any = await tools.get('objetivos_e_reservas')!.run(ctx, {})
        expect(result.objetivos[0]).toMatchObject({ nome: 'Viagem', falta: 7500, prazo: '2027-06-01' })
        expect(result.reservas[0]).toMatchObject({ nome: 'Emergência', meta: null })
    })

    it('a_classificar traz o nome da categoria sugerida', async () => {
        ;(services.inbox.getInbox as any).mockResolvedValue({
            total: 2,
            groups: [{ key: 'k', merchantKey: 'ifood', label: 'IFOOD', count: 2, totalAmount: 80, suggestion: { categoryId: 'cat-merc', source: 'RULE', confidence: 'HIGH' }, transactions: [{ id: 't1' }, { id: 't2' }] }],
        })
        const result: any = await tools.get('a_classificar')!.run(ctx, {})
        expect(result.grupos[0]).toMatchObject({ sugestao: { categoria: 'Mercado', motivo: 'regra da pessoa', confianca: 'alta' }, lancamento_ids: ['t1', 't2'] })
    })

    describe('categorias', () => {
        const lazer = { id: 'cat-lazer', name: 'Lazer', type: 'EXPENSE', userId: 'acc-1' }
        const all = [...categories, lazer]
        const rule = { id: 'r1', merchantKey: 'cinema', categoryId: 'cat-lazer', minAmount: null, maxAmount: null, hits: 4, createdAt: '2026-01-01T00:00:00.000Z' }

        beforeEach(() => {
            ;(services.categories.findAll as any).mockResolvedValue(all)
            ;(services.rules.list as any).mockResolvedValue([rule])
        })

        it('detalhe_da_categoria compara com os meses anteriores e o plano', async () => {
            ;(services.stats.getTransactionsBetween as any).mockResolvedValue([
                tx('a', { amount: 100, description: 'Feira' }),
                tx('b', { amount: 50, description: 'Feira', status: 'PENDING' }),
                tx('c', { amount: 90, date: new Date(2026, 9, 5, 12) }),
                tx('d', { amount: 30, date: new Date(2026, 7, 5, 12) }),
                tx('e', { amount: 999, categoryId: 'cat-lazer', category: lazer }),
            ])
            ;(services.plans.getPlan as any).mockResolvedValue({
                status: 'CONFIRMED',
                groups: [{ name: 'Essenciais', categories: [{ categoryId: 'cat-merc', committed: 0, plannedVariable: 400, spent: 150 }] }],
            })
            const result: any = await tools.get('detalhe_da_categoria')!.run(ctx, { categoria: 'mercado' })
            expect(services.stats.getTransactionsBetween).toHaveBeenCalledWith('acc-1', new Date(2026, 7, 1), new Date(2026, 10, 30, 23, 59, 59, 999))
            expect(result).toMatchObject({ categoria: 'Mercado', total: 150, pago: 100, pendente: 50, quantidade: 2, media_3_meses_anteriores: 40 })
            expect(result.meses_anteriores.map((m: any) => m.total)).toEqual([30, 0, 90])
            expect(result.plano).toEqual({ grupo: 'Essenciais', planejado: 400, resta: 250, confirmado: true })
            expect(result.onde).toEqual([{ descricao: 'Feira', despesas: 150, receitas: 0, quantidade: 2 }])
            expect(result.maiores[0]).toMatchObject({ id: 'a', valor: 100 })
        })

        it('no casal, o mesmo nome nas contas dos dois é uma categoria só', async () => {
            const ana = { id: 'da-ana', name: 'Mercado', type: 'EXPENSE', userId: 'ana' }
            const casal = { id: 'do-casal', name: 'Mercado', type: 'EXPENSE', userId: 'acc-1' }
            ;(services.categories.findAll as any).mockResolvedValue([ana, casal])
            ;(services.stats.getTransactionsBetween as any).mockResolvedValue([
                tx('a', { amount: 10, categoryId: 'da-ana', category: ana }),
                tx('b', { amount: 5, categoryId: 'do-casal', category: casal }),
            ])
            const result: any = await tools.get('somar_lancamentos')!.run(ctx, { categoria: 'Mercado' })
            expect(result.despesas.total).toBe(15)
        })

        it('conferir_categorias aponta o que foge da regra e do costume, sem decidir', async () => {
            const old = { date: new Date(2026, 8, 5, 12) }
            const inLazer = { categoryId: 'cat-lazer', category: lazer }
            ;(services.stats.getTransactionsBetween as any).mockResolvedValue([
                tx('p1', { description: 'Padaria Sol', ...old }),
                tx('p2', { description: 'Padaria Sol', ...old }),
                tx('p3', { description: 'Padaria Sol' }),
                tx('p4', { description: 'Padaria Sol', categorizedBy: 'MANUAL', ...inLazer }),
                tx('c1', { description: 'Cinema Centro' }),
                tx('c2', { description: 'Cinema Centro', ...old }),
                tx('m1', { description: 'Loja Mista' }),
                tx('m2', { description: 'Loja Mista', ...inLazer }),
                tx('parceiro', { description: 'Padaria Sol', userId: 'outro', ...inLazer }),
                tx('vazio', { categoryId: null, category: null }),
            ])
            const result: any = await tools.get('conferir_categorias')!.run(ctx, {})
            expect(result).toMatchObject({ conferidos: 5, sem_categoria: 1, suspeitos: 2 })
            const byId = Object.fromEntries(result.lancamentos.map((l: any) => [l.id, l]))
            expect(byId.p4).toMatchObject({ categoria_atual: 'Lazer', categoria_esperada: 'Mercado', escolhida_pela_pessoa: true, motivo: expect.stringMatching(/3 de 4/) })
            expect(byId.c1).toMatchObject({ categoria_esperada: 'Lazer', motivo: expect.stringMatching(/regra "cinema"/) })
            expect(result.lojas_em_mais_de_uma_categoria).toEqual([{ loja: 'Loja Mista', categorias: expect.arrayContaining([{ categoria: 'Lazer', vezes: 1 }]) }])
        })

        it('regras_de_categoria mostra as regras e as sugeridas', async () => {
            ;(services.rules.suggestions as any).mockResolvedValue([{ merchantKey: 'padaria sol', label: 'PADARIA SOL', categoryId: 'cat-merc', count: 3 }])
            const result: any = await tools.get('regras_de_categoria')!.run(ctx, {})
            expect(result.regras).toEqual([{ texto: 'cinema', categoria: 'Lazer', vezes_usada: 4 }])
            expect(result.sugeridas[0]).toMatchObject({ exemplo: 'PADARIA SOL', categoria: 'Mercado', lancamentos: 3 })
        })
    })

    describe('telas', () => {
        const pending = (id: string, day: Date, over = {}) => tx(id, { status: 'PENDING', recurrence: 'NONE', parentId: null, invoiceId: null, date: day, ...over })

        it('contas_pendentes separa por prazo, mostra só a próxima de cada série e deixa o crédito fora', async () => {
            ;(services.transactions.findAll as any).mockResolvedValue([
                pending('atrasada', new Date(2026, 10, 20, 12), { amount: 100 }),
                pending('hoje', new Date(2026, 10, 30, 12), { amount: 20, type: 'INCOME' }),
                pending('aluguel', new Date(2026, 11, 5, 12), { amount: 1500, recurrence: 'MONTHLY' }),
                pending('aluguel-2', new Date(2027, 0, 5, 12), { amount: 1500, recurrence: 'MONTHLY', parentId: 'aluguel' }),
                pending('credito', new Date(2026, 11, 1, 12), { amount: 77, card: cards[0], cardId: 'card-nu' }),
                pending('longe', new Date(2026, 11, 20, 12), { amount: 5 }),
            ])
            const result: any = await tools.get('contas_pendentes')!.run(ctx, {})
            expect(services.transactions.findAll).toHaveBeenCalledWith('acc-1', { status: 'PENDING' })
            expect(result).toMatchObject({ a_pagar: 1605, a_receber: 20, quantidade: 4 })
            expect(result.prazos.map((p: any) => [p.prazo, p.contas.map((c: any) => c.id)])).toEqual([
                ['atrasadas', ['atrasada']],
                ['hoje', ['hoje']],
                ['proximos_7_dias', ['aluguel']],
                ['depois', ['longe']],
            ])
        })

        it('recorrentes_e_parcelas soma as fixas do mês e o que falta das parcelas', async () => {
            const parcel = (n: number, over = {}) => pending(`n${n}`, new Date(2026, 10 + n, 10, 12), { description: 'Notebook', amount: 300, installments: 4, currentInstallment: n, parentId: 'n1-paga', ...over })
            ;(services.transactions.findAll as any).mockResolvedValue([
                parcel(4),
                parcel(3),
                pending('luz', new Date(2026, 11, 5, 12), { description: 'Luz', amount: 200, recurrence: 'MONTHLY' }),
                pending('luz-2', new Date(2027, 0, 5, 12), { description: 'Luz', amount: 200, recurrence: 'MONTHLY', parentId: 'luz' }),
                pending('avulsa', new Date(2026, 11, 5, 12)),
            ])
            const result: any = await tools.get('recorrentes_e_parcelas')!.run(ctx, {})
            expect(result.fixas_por_mes.a_pagar).toBe(200)
            expect(result.fixas).toEqual([expect.objectContaining({ descricao: 'Luz', frequencia: 'mensal', proxima: '2026-12-05' })])
            expect(result.parcelados).toEqual([expect.objectContaining({ proxima_parcela: '3/4', pendentes: 2, falta: 600 })])
        })

        it('recorrentes_e_parcelas converte semanal e anual para o mês, como a tela', async () => {
            const fixed = (id: string, amount: number, recurrence: string) => pending(id, new Date(2026, 11, 5, 12), { amount, recurrence })
            ;(services.transactions.findAll as any).mockResolvedValue([fixed('faxina', 100, 'WEEKLY'), fixed('seguro', 1200, 'YEARLY')])
            const result: any = await tools.get('recorrentes_e_parcelas')!.run(ctx, {})
            expect(result.fixas_por_mes).toEqual({ a_pagar: 533.33, a_receber: 0 })
        })

        it('fechamento_do_mes resume contra o plano e recusa mês que não chegou', async () => {
            ;(services.plans.getClosingSummary as any).mockResolvedValue({
                summary: { budgetAmount: 5000, plannedTotal: 4000, spentTotal: 3000, adherencePct: 75, savedFromWeeks: 100, leftover: 1900 },
                pendingWishes: [{ name: 'Tênis', estimatedAmount: 400 }],
            })
            const run = (input: any) => tools.get('fechamento_do_mes')!.run(ctx, input) as Promise<any>
            expect(await run({ mes: 10 })).toMatchObject({ mes: '2026-10', ainda_em_andamento: false, percentual_do_planejado: 75, sobra: 1900, desejos_sem_decisao: [{ nome: 'Tênis' }] })
            expect((await run({ ano: 2027, mes: 5 })).erro).toBeDefined()
        })
    })
})

describe('tools de escrita', () => {
    let services: WriteToolServices
    let tools: Map<string, WriteTool>

    beforeEach(() => {
        services = {
            transactions: {
                create: vi.fn().mockResolvedValue({ id: 'new-tx' }),
                findById: vi.fn(async (_acc: string, id: string) => tx(id, { amount: id === 't1' ? 30 : 20 })),
            },
            categories: { findAll: vi.fn().mockResolvedValue(categories) },
            cards: { findAll: vi.fn().mockResolvedValue(cards) },
            goals: { create: vi.fn().mockResolvedValue({ id: 'goal-1' }) },
            inbox: { categorize: vi.fn().mockResolvedValue({ updated: 2, ruleSuggestion: null }) },
            rules: {
                create: vi.fn().mockResolvedValue({ id: 'rule-1' }),
                update: vi.fn().mockResolvedValue({ id: 'rule-0' }),
                list: vi.fn().mockResolvedValue([]),
                getGenericTerms: vi.fn().mockResolvedValue({ terms: DEFAULT_GENERIC_TERMS }),
            },
            stats: { getTransactionsBetween: vi.fn().mockResolvedValue([]) },
        } as unknown as WriteToolServices
        tools = new Map(buildWriteTools(services).map((t) => [t.name, t]))
    })

    it('criar_lancamento monta o resumo e só grava no apply', async () => {
        const tool = tools.get('criar_lancamento')!
        const { summary, payload } = await tool.prepare(ctx, { descricao: 'Feira', valor: 45, tipo: 'despesa', data: '2026-11-29', categoria: 'mercado', cartao: 'Nubank' })
        expect(summary).toContain('Registrar despesa de R$')
        expect(summary).toContain('"Feira" em 29/11/2026, categoria Mercado no Nubank (crédito)')
        expect(services.transactions.create).not.toHaveBeenCalled()

        await tool.apply(ctx, payload)
        const [account, dto] = (services.transactions.create as any).mock.calls[0]
        expect(account).toBe('acc-1')
        expect(dto).toMatchObject({ description: 'Feira', amount: 45, type: 'EXPENSE', status: 'PAID', categoryId: 'cat-merc', cardId: 'card-nu', paymentMethod: 'CREDIT' })
        expect(dto.date).toEqual(new Date(2026, 10, 29, 12))
    })

    it('criar_lancamento recusa categoria do outro tipo, cartão de fora e data impossível', async () => {
        const tool = tools.get('criar_lancamento')!
        await expect(tool.prepare(ctx, { descricao: 'x', valor: 1, tipo: 'receita', data: '2026-11-01', categoria: 'Mercado' })).rejects.toThrow(/Mercado é de despesa/)
        await expect(tool.prepare(ctx, { descricao: 'x', valor: 1, tipo: 'despesa', data: '2026-11-01', cartao: 'outro' })).rejects.toThrow(/Não achei o cartão.*Nubank/)
        await expect(tool.prepare(ctx, { descricao: 'x', valor: 1, tipo: 'despesa', data: '2026-02-31' })).rejects.toThrow(/Data inválida/)
        await expect(tool.prepare(ctx, { descricao: 'x', valor: 1, tipo: 'despesa', data: '2026-11-01', cartao: 'card-cc', forma_pagamento: 'credito' })).rejects.toThrow(/não tem função crédito/)
    })

    it('criar_lancamento em conta corrente vira débito', async () => {
        const { payload } = await tools.get('criar_lancamento')!.prepare(ctx, { descricao: 'Pix', valor: 10, tipo: 'despesa', data: '2026-11-01', cartao: 'itaú' })
        expect(payload.paymentMethod).toBe('DEBIT')
    })

    describe('classificar_lancamentos', () => {
        const prepare = (input: any) => tools.get('classificar_lancamentos')!.prepare(ctx, input)
        const found = (list: any[]) => (services.transactions.findById as any).mockImplementation(async (_acc: string, id: string) => list.find((t) => t.id === id))
        const lazer = { id: 'cat-lazer', name: 'Lazer', type: 'EXPENSE' }

        it('tira repetidos, mostra o que muda e deixa de fora o que já está certo', async () => {
            found([
                tx('t1', { description: 'Padaria', amount: 30, categoryId: null, category: null }),
                tx('t2', { description: 'Feira', amount: 20, categoryId: 'cat-lazer', category: lazer }),
                tx('t3', { description: 'Já certo', amount: 99 }),
            ])
            const { summary, payload } = await prepare({ lancamento_ids: ['t1', 't2', 't1', 't3'], categoria: 'mercado' })
            expect(summary).toMatch(/^Classificar 2 lançamentos \(R\$\s50,00\) como Mercado: Padaria, Feira\. Trocam de categoria: Lazer$/)
            expect(payload).toEqual({ transactionIds: ['t1', 't2'], categoryId: 'cat-merc' })
        })

        it('recusa o que não pode: parceiro, cancelado, tipos misturados, categoria do outro tipo e nada a mudar', async () => {
            found([
                tx('parceiro', { userId: 'parceiro' }),
                tx('cancelado', { status: 'CANCELLED', description: 'Luz' }),
                tx('gasto', { categoryId: null }),
                tx('renda', { type: 'INCOME', description: 'Freela', categoryId: null }),
                tx('certo'),
            ])
            const run = (ids: string[], categoria = 'Mercado') => prepare({ lancamento_ids: ids, categoria })
            await expect(run(['parceiro'])).rejects.toThrow(/desta conta/)
            await expect(run(['cancelado'])).rejects.toThrow(/cancelado.*Luz/)
            await expect(run(['gasto', 'renda'])).rejects.toThrow(/Receitas: Freela/)
            await expect(run(['gasto'], 'Salário')).rejects.toThrow(/Salário é de receita/)
            await expect(run(['gasto'], 'Viagem')).rejects.toThrow(/Opções: Mercado\./)
            await expect(run(['certo'])).rejects.toThrow(/Já está tudo em Mercado/)
        })

        it('na conta do casal, usa a categoria da própria conta', async () => {
            ;(services.categories.findAll as any).mockResolvedValue([
                { id: 'da-ana', name: 'Mercado', type: 'EXPENSE', userId: 'ana' },
                { id: 'do-casal', name: 'Mercado', type: 'EXPENSE', userId: 'acc-1' },
            ])
            found([tx('t1', { categoryId: null })])
            expect((await prepare({ lancamento_ids: ['t1'], categoria: 'Mercado' })).payload.categoryId).toBe('do-casal')
        })

        it('aplica pela caixa de entrada e devolve a regra sugerida', async () => {
            const tool = tools.get('classificar_lancamentos')!
            // Proposta gravada antes desta versão tem o mesmo formato.
            expect(await tool.apply(ctx, { transactionIds: ['t1', 't2'], categoryId: 'cat-merc' })).toEqual({ classificados: 2 })
            expect(services.inbox.categorize).toHaveBeenCalledWith('acc-1', ['t1', 't2'], 'cat-merc')
            ;(services.inbox.categorize as any).mockResolvedValue({ updated: 1, ruleSuggestion: { merchantKey: 'ifood', categoryId: 'cat-merc', label: 'IFOOD' } })
            expect(await tool.apply(ctx, { transactionIds: ['t1'], categoryId: 'cat-merc' })).toEqual({ classificados: 1, regra_sugerida: 'sempre colocar "IFOOD" em Mercado' })
        })
    })

    describe('criar_regra_de_categoria', () => {
        const prepare = (input: any) => tools.get('criar_regra_de_categoria')!.prepare(ctx, input)
        const rule = (over = {}) => ({ id: 'rule-0', merchantKey: 'ifood', categoryId: 'cat-merc', minAmount: null, maxAmount: null, createdAt: '2026-01-01T00:00:00.000Z', hits: 0, ...over })

        it('mostra o que a regra pegaria e cria regra manual', async () => {
            ;(services.stats.getTransactionsBetween as any).mockResolvedValue([
                tx('a', { description: 'IFOOD *PIZZA' }),
                tx('b', { description: 'IFOOD *PIZZA' }),
                tx('c', { description: 'Farmácia' }),
                tx('d', { description: 'IFOOD', type: 'INCOME' }),
            ])
            const { summary, payload } = await prepare({ texto: 'IFOOD', categoria: 'Mercado' })
            expect(summary).toBe('Criar a regra: sempre colocar "IFOOD" em Mercado. Vale para os próximos. Nos últimos 3 meses, pegaria 2 lançamentos: IFOOD *PIZZA (2)')
            await tools.get('criar_regra_de_categoria')!.apply(ctx, payload)
            expect(services.rules.create).toHaveBeenCalledWith('acc-1', { description: 'IFOOD', categoryId: 'cat-merc', source: 'MANUAL' })
        })

        it('recusa nome genérico e regra repetida', async () => {
            ;(services.rules.list as any).mockResolvedValue([rule()])
            await expect(prepare({ texto: 'pix recebido', categoria: 'Mercado' })).rejects.toThrow(/genérico demais/)
            await expect(prepare({ texto: 'IFOOD', categoria: 'Mercado' })).rejects.toThrow(/Já existe a regra/)
        })

        it('mesmo nome com outra categoria troca a regra que existe', async () => {
            ;(services.rules.list as any).mockResolvedValue([rule({ categoryId: 'cat-sal' })])
            const { summary, payload } = await prepare({ texto: 'IFOOD', categoria: 'Mercado' })
            expect(summary).toContain('Trocar a regra de "IFOOD": de Salário para Mercado')
            await tools.get('criar_regra_de_categoria')!.apply(ctx, payload)
            expect(services.rules.update).toHaveBeenCalledWith('acc-1', 'rule-0', { categoryId: 'cat-merc', source: 'MANUAL' })
            expect(services.rules.create).not.toHaveBeenCalled()
        })
    })

    it('criar_objetivo exige prazo no futuro', async () => {
        const tool = tools.get('criar_objetivo')!
        await expect(tool.prepare(ctx, { nome: 'Carro', valor_meta: 1000, prazo: '2020-01-01' })).rejects.toThrow(/futuro/)
        const { payload } = await tool.prepare(ctx, { nome: 'Carro', valor_meta: 50000, prazo: '2028-01-01' })
        await tool.apply(ctx, payload)
        expect(services.goals.create).toHaveBeenCalledWith('acc-1', { name: 'Carro', targetAmount: 50000, deadline: new Date(2028, 0, 1, 12) })
    })
})
