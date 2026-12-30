# ADR-020: Regras de categoria sugeridas pelo histórico, só com confirmação

- **Data**: 2026-11-05
- **Revisado**: 2026-12-30
- **Status**: Aceito
- **Decisores**: Guilherme Ramos Nepomuceno
- **Tags**: categorização, banco

## Contexto e problema

As regras de categoria ("sempre colocar X em Y") eram criadas à mão, ou surgiam da pergunta feita ao categorizar. Muita gente já tinha classificado o mesmo comerciante várias vezes, sempre na mesma categoria, sem nunca criar a regra. Criar a regra sozinho arriscaria classificar errado sem a pessoa saber.

## Opções consideradas

- Sugerir a partir do histórico e só criar a regra com confirmação
- Criar a regra automaticamente depois de N classificações iguais
- Não sugerir nada e depender da criação manual

## Decisão

- `buildRuleSuggestions` (`src/utils/rule-suggestions.ts`, com testes) olha as classificações manuais. Um comerciante vira candidato quando:
  - foi classificado igual pelo menos 2 vezes (`SUGGESTION_MIN_COUNT`);
  - as classificações recentes concordam, dentro das últimas 5 (`SUGGESTION_RECENT_WINDOW`).
- **Uma compra parcelada conta uma vez**, e não uma por parcela: 12x de uma TV é uma classificação só. As parcelas da mesma compra são reconhecidas em `src/utils/installment-purchase.ts`: pelo vínculo entre elas quando lançadas à mão, e por loja, número de parcelas e valor ([ADR-029](029-parcelas-previstas-e-mesma-compra-a-mao.md)) quando vêm do banco ou de extrato.
- **Sugestão que vem de compra parcelada pergunta antes se é compra ou assinatura** (`fromInstallments`). A regra vale para a loja inteira, então só faz sentido no que se repete. "Compra parcelada" dispensa a sugestão; "assinatura" cria a regra. O título deixa uma opção marcada, e o número de parcelas não decide nada. Vale também para a pergunta feita ao categorizar ([ADR-006](006-categorizacao-em-servico-unico.md)).
- No máximo 15 sugestões por vez (`SUGGESTION_LIMIT`).
- A sugestão aparece na tela de Regras e só vira regra quando a pessoa confirma.
- Sugestões dispensadas ficam em `Setting.dismissedRuleKeys` (JSON com a lista de `merchantKey`), na migration `20261105150000_dismissed_rule_keys`, e não voltam a aparecer.

### Consequências positivas

- Aproveita o trabalho que a pessoa já fez, sem tirar dela o controle.
- O cálculo é puro e testável, sem tabela nova.

### Consequências negativas

- A lista de dispensadas cresce sem limite dentro de um JSON e não tem índice.
- Dispensar é para sempre. Não há tela para desfazer.

## Links

- [ADR-024](024-migrations-somente-aditivas.md)
