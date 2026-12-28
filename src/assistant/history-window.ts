// Histórico que vai para o provedor. Tudo o que já foi consultado voltaria em
// cada pedido, e as consultas pesam muito mais que a conversa. Passando do
// teto, as perguntas antigas vão só com a pergunta e a resposta; as últimas
// vão inteiras. O histórico gravado não muda.
//
// Só para o Gemini (formato da OpenAI): o Claude recusa histórico editado.

export const TRIM_ABOVE_CHARS = 60_000
export const KEEP_FULL_TURNS = 2

interface ChatMessage {
    role: string
    content?: unknown
}

const size = (messages: unknown[]) => JSON.stringify(messages).length

function splitTurns(messages: ChatMessage[]): ChatMessage[][] {
    const turns: ChatMessage[][] = []
    for (const message of messages) {
        if (message.role === 'user' || turns.length === 0) turns.push([])
        turns[turns.length - 1].push(message)
    }
    return turns
}

// Pergunta que ficou sem resposta (interrompida) sai inteira.
function condense(turn: ChatMessage[]): ChatMessage[] {
    const answer = turn
        .filter((m) => m.role === 'assistant' && typeof m.content === 'string' && m.content)
        .map((m) => m.content)
        .join('\n\n')
    return turn[0].role === 'user' && answer ? [turn[0], { role: 'assistant', content: answer }] : []
}

// O corte anda aos saltos, só quando passa do teto: entre um salto e outro o
// começo do histórico fica igual, e o cache do provedor continua valendo.
export function trimHistory(history: unknown[]): { messages: unknown[]; trimmed: boolean } {
    const turns = splitTurns(history as ChatMessage[])
    const full = turns.map(size)
    const condensed = turns.map(condense)
    const small = condensed.map(size)

    let cut = 0
    let total = 0
    for (let i = 0; i < turns.length; i++) {
        total += full[i]
        const next = i + 1 - KEEP_FULL_TURNS
        if (total <= TRIM_ABOVE_CHARS) continue
        for (; cut < next; cut++) total += small[cut] - full[cut]
    }
    if (cut === 0) return { messages: history, trimmed: false }
    return { messages: [...condensed.slice(0, cut).flat(), ...turns.slice(cut).flat()], trimmed: true }
}
