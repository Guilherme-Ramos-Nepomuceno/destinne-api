# ADR-041: Um nome, uma categoria

- **Data**: 2026-12-30
- **Status**: Aceito
- **Decisores**: Guilherme Ramos Nepomuceno
- **Tags**: categorização, dados

## Contexto e problema

A API criava uma categoria nova a cada pedido, sem olhar as que já existiam. Quem digitava "mercado" tendo "Mercado" ficava com as duas, e o gasto, as regras e o valor planejado se dividiam entre elas. A criação também parte da revisão do banco e da importação de extrato, onde a pessoa não vê a lista inteira.

## Opções consideradas

- **Recusar com erro**: a pessoa teria de fechar o formulário e procurar a categoria na lista. Na importação, isso interrompe a revisão.
- **Restrição única no banco**: falharia nas contas que já têm repetidas, e não ignora maiúsculas sem uma coluna a mais.
- **Devolver a que já existe** (escolhida): quem pediu a categoria recebe uma que serve, e a tela avisa.

## Decisão

- Duas categorias são a mesma quando têm o mesmo tipo (receita ou despesa) e o mesmo nome, sem contar maiúscula, minúscula e espaço sobrando. **Acento conta**: "Saúde" e "Saude" são duas.
- `POST /categories` com um nome que já existe devolve a categoria da pessoa com `reused: true`, sem mudar grupo, ícone nem cor. Se o pedido é de uma categoria de sistema fora dos totais, a que existia passa a ficar fora dos totais também.
- Renomear para um nome que já existe responde 409.
- Repetidas antigas **só são juntadas com confirmação**. `GET /categories/duplicates` lista os grupos, com a mais usada primeiro, e `POST /categories/:id/merge` move para ela lançamentos, estornos, regras, desejos, mapa do banco, fila de revisão e plano do mês, e apaga a outra. É tudo ou nada.
- No plano do mês, os valores das duas são somados. Regra idêntica nas duas fica uma vez só.
- Não se juntam categorias que contam de formas diferentes nos totais (fora dos totais ou estorno), porque isso mudaria o gasto de meses passados.
- Na conta do casal, a regra vale só para as categorias da própria conta. A do parceiro com o mesmo nome é dele.

## Confirmação

`category-name.spec.ts` e `category.service.spec.ts` cobrem a comparação e a criação. `merge-categories.int.spec.ts` confere a junção no banco real, tabela por tabela.

### Consequências positivas

- O gasto de um assunto fica num lugar só, venha de onde vier o pedido.

### Consequências negativas

- Sem restrição única no banco, dois pedidos simultâneos ainda podem criar a repetida. Ela aparece na lista para juntar.
- Tabela nova que guarde id de categoria precisa entrar na junção.
- Juntar não tem como desfazer.

## Links

- [ADR-006](006-categorizacao-em-servico-unico.md), [ADR-023](023-backend-como-fonte-dos-dados-padrao.md)
