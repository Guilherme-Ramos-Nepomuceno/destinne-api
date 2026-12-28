// Onde foi o tempo de uma resposta do assistente, numa linha de log. Só nomes
// de tool e tempos: nunca a pergunta, a resposta nem ids.
export class TurnTiming {
    private readonly startedAt = Date.now()
    private preparedMs = 0
    private contextChars = 0
    private readonly rounds: string[] = []
    private readonly tools: string[] = []

    prepared(contextChars: number) {
        this.contextChars = contextChars
        this.preparedMs = Date.now() - this.startedAt
    }

    round({ firstMs, totalMs }: { firstMs: number | null; totalMs: number }) {
        this.rounds.push(firstMs === null ? `${totalMs}ms` : `${totalMs}ms (1º sinal ${firstMs}ms)`)
    }

    tool(name: string, ms: number) {
        this.tools.push(`${name} ${ms}ms`)
    }

    line(provider: string, model: string, outcome: string): string {
        return [
            `[assistant] resposta ${outcome} em ${Date.now() - this.startedAt}ms`,
            `${provider} ${model}`,
            `preparo ${this.preparedMs}ms`,
            `histórico ${Math.round(this.contextChars / 1000)} mil caracteres`,
            `IA ${this.rounds.length}x: ${this.rounds.join(', ') || '-'}`,
            `consultas: ${this.tools.join(', ') || '-'}`,
        ].join(' | ')
    }
}
