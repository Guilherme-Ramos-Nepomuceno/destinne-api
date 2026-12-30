# ADR-025: Conexão da Pluggy pelo itemId e aviso por webhook, com a conta de cada pessoa

- **Data**: 2026-11-10
- **Revisado**: 2026-12-30
- **Status**: Aceito
- **Decisores**: Guilherme Ramos Nepomuceno
- **Tags**: integração, open-finance, notificações

## Contexto e problema

Conectar um banco exigia dois passos manuais: criar as credenciais no dashboard da Pluggy e depois copiar o `itemId` de lá para o app. Depois de conectado, o extrato só chegava quando a pessoa abria o app ([ADR-007](007-sincronizacao-automatica-da-pluggy.md)). Esses foram os dois maiores motivos de abandono.

Tudo precisa caber no plano gratuito de cada pessoa (MeuPluggy, uso pessoal), sem custo para o Destinne.

## O que foi verificado na conta gratuita (2026-11-10)

Teste feito com credenciais reais de uma conta gratuita:

- `createConnectToken` funciona, inclusive com `webhookUrl`, `clientUserId` e `oauthRedirectUri`. Com o token, `GET /connectors` mostra só o MeuPluggy (id 200, OAuth).
- Criar um item direto pela API é recusado: `400 CREATE_ITEMS_API_FREE_DISABLED`, com a mensagem "Free subscription can only create items through our Connect Widget".
- O mesmo pedido, feito pelo widget Pluggy Connect com esse token, funciona. O item é criado e o botão "Conectar" abre um popup com o login do MeuPluggy.
- `createWebhook` e `deleteWebhook` funcionam com as credenciais da conta gratuita.

## O que mudou na Pluggy (verificado em 2026-12-29)

O MeuPluggy virou o Pluggy Passport. Em "Acesso via API", a pessoa escolhe os bancos e recebe `clientId`, `clientSecret` e um `itemId` por banco. Teste com uma credencial real, pelo mesmo SDK da API:

- Contas, lançamentos, faturas, investimentos e `GET /items/{id}` respondem. Os itens são do conector 200.
- `GET /v2/items` responde vazio: não dá para listar os bancos, o `itemId` precisa ser copiado.
- `GET /webhooks` é recusado (`403 WEBHOOKS_READ_NOT_ALLOWED`). Pelo [changelog de 2026.11](https://docs.pluggy.ai/en/changelog/2026.11.md), criar, editar e apagar webhook pela API também é recusado desde 23/11; só pelo dashboard.
- O widget restrito ao conector 200 já falhou em uso real com "O id do conector especificado 200 não está disponível". A causa não foi confirmada.
- Não testado: apagar item com essa credencial.

## Opções consideradas

- **Colar o `itemId` junto com as chaves** (escolhida para conectar): os três valores saem da mesma tela do Passport e entram num formulário só.
- **Criar o item direto pela API**: recusado na conta gratuita (`CREATE_ITEMS_API_FREE_DISABLED`).
- **Widget Pluggy Connect com o connect token da pessoa** (alternativa): dispensa o `itemId`, mas depende de o conector 200 estar disponível no widget.
- Para o extrato chegar: **só a sincronização ao entrar** ([ADR-007](007-sincronizacao-automatica-da-pluggy.md)), que depende de a pessoa abrir o app, ou **webhook da Pluggy com push** (escolhida).

## Decisão

### Conexão pelo itemId

- O primeiro formulário pede `clientId`, `clientSecret` e o `itemId` do primeiro banco. O front salva as chaves (`POST /pluggy/connection`) e em seguida adiciona o banco (`POST /pluggy/items`).
- Se as chaves valem e o banco não, as chaves ficam salvas e a tela pede só o `itemId` de novo.
- Os outros bancos entram um a um, em "Adicionar banco".
- Teste: `lib/__tests__/pluggy-credentials.test.ts` e `e2e/bank-direct.spec.ts` (destinne).

### Cadastro preenchido pelo banco

- `GET /pluggy/items/:itemId/accounts` devolve, para cada conta ainda não ligada, uma sugestão de cadastro: nome, banco, final, tipo, limite, fechamento e vencimento. O que o banco não informa vem nulo, e o formulário diz o que falta.
- Nada é criado sozinho: a pessoa confere, salva, e a conta já fica ligada. Fechamento ou vencimento em branco recebem o dia comum daquele banco.
- O conector é sempre o MeuPluggy, então o banco sai do código no número de transferência (`260/0001/12345-6`) de qualquer conta do item e, sem ele, do nome das contas.
- Se um cartão do app parece ser a conta (mesmo banco e mesmo final, ou o único possível daquele banco), ele vem escolhido. Na dúvida, nenhum é sugerido.
- Teste: `src/utils/test/pluggy-card-suggestion.spec.ts`; `lib/__tests__/pluggy-account-card.test.ts` e `e2e/bank-direct.spec.ts` (destinne).

### Widget, como alternativa

- Fica em "Adicionar banco", para quem não tem o `itemId`, e é o caminho para autorizar de novo um banco já conectado.

- `POST /pluggy/connect-token` gera, com as credenciais da própria pessoa, um connect token de 30 minutos (`clientUserId` = id dela, `avoidDuplicates`).
- O front abre o Pluggy Connect restrito ao MeuPluggy (`connectorIds: [200]`, `selectedConnectorId: 200`). No `onSuccess`, envia o `item.id` para o `POST /pluggy/items` que já existia.

### Quem ainda não conectou

- A tela do banco mostra a conexão direta pelo Destinne como "em breve", com "Me avise quando chegar". O pedido fica em `User.bankDirectInterestAt`, um sinal de demanda que não some com a retenção dos eventos. No demo, a rota é bloqueada.
- A conexão disponível hoje é a da credencial da própria pessoa na Pluggy, com o passo a passo junto do formulário. Teste: `e2e/bank-direct.spec.ts` (destinne).

### Webhook e push

- Cada conexão ganha um webhook na aplicação Pluggy da pessoa, com o evento `all` (os eventos tratados estão no [ADR-028](028-saude-da-conexao-e-investimentos-da-pluggy.md)). Ele aponta para `POST {API_PUBLIC_URL}/webhooks/pluggy/:connectionId`.
- Com a mudança de 23/11, o registro pela API é recusado: a falha só vai para o log, e quem conecta agora sincroniza ao abrir o app. Falta decidir o substituto do webhook. O que segue vale para webhooks já registrados.
- O webhook é registrado ao salvar as credenciais, ao adicionar um item e, para conexões que já existiam, no próximo sync. Sem `API_PUBLIC_URL`, como no dev local, nada é registrado.
- **Autenticação:** a Pluggy não assina webhooks. Cada conexão tem um segredo próprio, enviado no header `x-dominio-webhook-secret`, e o banco guarda só o hash sha256 dele. Conexão desconhecida recebe 404, e segredo errado recebe 401; a Pluggy não reenvia nenhum dos dois.
- **Processamento:** a resposta é 202 na hora, porque a Pluggy espera até 10 segundos. Em segundo plano roda `sync(..., { source: 'webhook' })`, que ignora o intervalo de 6 horas do sync automático, mas respeita a trava e nunca lança erro.
- **Marcação para o push:** se o sync trouxe pendências novas, a conexão é marcada com `bankNotifyPendingSince`.
- **Push "N lançamentos novos do banco para revisar":**
  - sai no máximo uma vez por dia (`NotificationLog` do tipo `BANK_TRANSACTIONS`), só entre 8h e 21h;
  - não conta no teto semanal dos avisos do plano;
  - tem preferência própria (`notificationPrefs.bankTransactions`, ligada por padrão).
- **Fora do horário:** se o webhook chegar de madrugada, o job de notificações (de hora em hora) entrega o aviso depois. Se a pessoa já revisou tudo pelo app, a marca é limpa sem aviso.
- **Troca de credenciais:** o webhook antigo é apagado na aplicação anterior, usando a credencial anterior, e um novo é registrado.

### Consequências positivas

- Conectar é colar três valores da mesma tela e tocar num botão, sem depender do widget.
- Para quem já tem webhook, o extrato chega e avisa sozinho.
- O custo continua zero: o acesso pessoal do Passport é gratuito para ler os próprios dados.

### Consequências negativas

- A pessoa volta a copiar o `itemId`, um por banco, o que já foi motivo de abandono. O formulário único reduz o atrito, mas não o elimina.
- Quem conecta agora não recebe o aviso de lançamentos novos sem abrir o app.
- No MeuPluggy, o item espelho só atualiza quando o item original atualiza, mais ou menos a cada 24h. O aviso chega no máximo uma vez por dia, não em tempo real.
- Pelo widget, cada banco do MeuPluggy é autorizado separadamente, o que dá um item por banco.
- A API precisa responder em 10 segundos. Ela é mantida acordada ([ADR-026](026-job-de-notificacoes-na-api-e-api-acordada.md)); se o monitor parar, a Pluggy tenta de novo depois de ~15 minutos e de ~2 horas.
- A autorização do MeuPluggy vale 1 ano. Depois disso, a pessoa precisa conectar de novo. O app avisa 30 e 7 dias antes ([ADR-028](028-saude-da-conexao-e-investimentos-da-pluggy.md)).

## Links

- [ADR-007](007-sincronizacao-automatica-da-pluggy.md)
- [ADR-008](008-rituais-pwa-e-web-push.md), [ADR-026](026-job-de-notificacoes-na-api-e-api-acordada.md), [ADR-028](028-saude-da-conexao-e-investimentos-da-pluggy.md)
- [Pluggy: Meu Pluggy para uso pessoal](https://docs.pluggy.ai/en/docs/guides/meu-pluggy-personal-use)
- [Pluggy Passport: guia da API](https://passport.pluggy.ai/api-guide)
- [Pluggy: Webhooks](https://docs.pluggy.ai/docs/webhooks)
