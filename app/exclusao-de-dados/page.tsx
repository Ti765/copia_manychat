export const metadata = {
  title: 'Exclusão de Dados — Gatilho Instagram',
}

export default function ExclusaoDeDados() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-bold text-preto">Exclusão de Dados</h1>

      <div className="mt-6 space-y-6 text-neutral-700">
        <p>
          Se você comentou ou enviou mensagem para a conta do Instagram
          conectada a esta automação e deseja que os dados dessa interação
          sejam removidos do nosso banco de dados, envie um pedido de
          exclusão pelo e-mail abaixo.
        </p>

        <section>
          <h2 className="text-lg font-semibold text-preto">Como solicitar</h2>
          <p className="mt-2">
            Envie um e-mail para{' '}
            <a href="mailto:mauricio.bernejo@outlook.com" className="text-marca underline">
              mauricio.bernejo@outlook.com
            </a>{' '}
            informando o seu @ (nome de usuário) do Instagram. Vamos localizar
            e remover os dados associados a esse identificador — mensagens,
            comentários registrados e qualquer estado de automação vinculado
            a ele.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-preto">Prazo</h2>
          <p className="mt-2">
            O pedido é processado em até 15 dias corridos. Você recebe uma
            confirmação por e-mail quando a exclusão for concluída.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-preto">O que é removido</h2>
          <p className="mt-2">
            O registro de contato associado ao seu identificador do
            Instagram, o histórico de mensagens trocadas com a automação e
            qualquer resposta armazenada em fluxos de qualificação. Metadados
            agregados e anônimos, que não identificam você individualmente,
            podem ser mantidos para fins estatísticos.
          </p>
        </section>
      </div>
    </main>
  )
}
