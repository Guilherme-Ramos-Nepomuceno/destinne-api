import http from 'http'
import { AddressInfo } from 'net'
import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import { expressSseAdapter } from '../express-sse.adapter'
import { ChatSession } from '../../types/usecases/assistant.usecase'

describe('expressSseAdapter', () => {
    let server: http.Server | undefined

    afterEach(() => {
        server?.closeAllConnections()
        server?.close()
    })

    function listen(session: ChatSession): Promise<number> {
        const app = express()
        app.post('/chat', expressSseAdapter({ handle: async () => ({ session }) }))
        return new Promise((resolve) => {
            server = app.listen(0, () => resolve((server!.address() as AddressInfo).port))
        })
    }

    it('conexão que cai no meio não interrompe a resposta', async () => {
        let release!: () => void
        const dropped = new Promise<void>((resolve) => (release = resolve))
        let finish!: (answer: string) => void
        const finished = new Promise<string>((resolve) => (finish = resolve))

        const port = await listen({
            conversationId: 'conv-1',
            run: async (emit) => {
                emit({ type: 'text', delta: 'Você ' })
                await dropped
                emit({ type: 'text', delta: 'gastou' })
                emit({ type: 'done', stop: 'end' })
                finish('gravada')
            },
        })

        await new Promise<void>((resolve) => {
            const req = http.request({ port, path: '/chat', method: 'POST' }, (res) => {
                res.once('data', () => {
                    res.on('close', () => resolve())
                    res.on('error', () => { })
                    req.destroy()
                })
            })
            req.on('error', () => { })
            req.end()
        })
        release()
        expect(await finished).toBe('gravada')
    })
})
