## Fluxo Git por tarefa — regra básica

Para cada tarefa, crie uma branch dedicada a partir da `main` atualizada. Faça todos os commits relacionados nela e abra apenas um PR para `main`. Atualizações posteriores devem usar a mesma branch e o mesmo PR. Antes da integração, confirme o check `Validate` do GitHub Actions e o Vercel Preview verdes no SHA mais recente. Push direto para `main` é proibido, inclusive mediante autorização.
