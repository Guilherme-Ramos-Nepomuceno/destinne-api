import { describe, expect, it } from 'vitest'
import { TRIM_ABOVE_CHARS, trimHistory } from '../history-window'

const turn = (n: number, toolChars: number) => [
    { role: 'user', content: `pergunta ${n}` },
    { role: 'assistant', content: null, tool_calls: [{ id: `c${n}`, type: 'function', function: { name: 'x', arguments: '{}' }, extra_content: { google: { thought_signature: 's' } } }] },
    { role: 'tool', tool_call_id: `c${n}`, content: 'd'.repeat(toolChars) },
    { role: 'assistant', content: `resposta ${n}` },
]

describe('trimHistory', () => {
    it('abaixo do teto não mexe em nada', () => {
        const history = [...turn(1, 100), ...turn(2, 100)]
        expect(trimHistory(history)).toEqual({ messages: history, trimmed: false })
    })

    it('acima do teto, as antigas ficam só com pergunta e resposta e as 2 últimas inteiras', () => {
        const history = [1, 2, 3, 4].flatMap((n) => turn(n, 20_000))
        const { messages, trimmed } = trimHistory(history)
        expect(trimmed).toBe(true)
        expect(messages).toEqual([
            { role: 'user', content: 'pergunta 1' },
            { role: 'assistant', content: 'resposta 1' },
            { role: 'user', content: 'pergunta 2' },
            { role: 'assistant', content: 'resposta 2' },
            ...turn(3, 20_000),
            ...turn(4, 20_000),
        ])
        expect(JSON.stringify(messages).length).toBeLessThan(TRIM_ABOVE_CHARS)
    })

    it('entre um corte e outro o começo continua igual (cache do provedor)', () => {
        const four = [1, 2, 3, 4].flatMap((n) => turn(n, 18_000))
        const before = trimHistory(four).messages
        const after = trimHistory([...four, ...turn(5, 500)]).messages
        expect(after.slice(0, before.length)).toEqual(before)
    })

    it('pergunta antiga interrompida sai, sem deixar chamada sem resultado', () => {
        const stopped = [{ role: 'user', content: 'parou' }, ...turn(9, 70_000).slice(1, 3)]
        const { messages } = trimHistory([...stopped, ...turn(2, 10), ...turn(3, 10)])
        expect(messages).toEqual([...turn(2, 10), ...turn(3, 10)])
    })
})
