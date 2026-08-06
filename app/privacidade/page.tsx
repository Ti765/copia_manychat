export const metadata = {
  title: 'Política de Privacidade — Gatilho Instagram',
}

export default function Privacidade() {
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="text-2xl font-bold text-preto">Política de Privacidade</h1>
      <p className="mt-2 text-sm text-neutral-500">Última atualização: agosto de 2026</p>

      <div className="mt-6 space-y-6 text-neutral-700">
        <p>
          O Gatilho Instagram é uma ferramenta de automação que responde
          comentários e mensagens diretas em uma conta profissional do
          Instagram, de acordo com regras configuradas pelo titular dessa
          conta. Esta política descreve quais dados são tratados e como.
        </p>

        <section>
          <h2 className="text-lg font-semibold text-preto">Quais dados são tratados</h2>
          <ul className="mt-2 list-disc space-y-1 pl-5">
            <li>
              Identificador e nome de usuário do Instagram de quem comenta ou
              envia mensagem para a conta conectada.
            </li>
            <li>
              O texto de comentários e mensagens recebidas, na medida
              necessária para decidir e enviar a resposta automática
              configurada.
            </li>
            <li>
              Metadados da interação: data e hora, qual publicação foi
              comentada, e o histórico de mensagens enviadas pelo sistema.
            </li>
          </ul>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-preto">Como os dados são usados</h2>
          <p className="mt-2">
            Esses dados servem exclusivamente para operar as automações
            configuradas pelo titular da conta — decidir se uma palavra-chave
            foi mencionada, enviar a resposta correspondente e respeitar as
            janelas de tempo exigidas pelo Instagram para envio de mensagens.
            Não usamos esses dados para publicidade, não os vendemos e não os
            compartilhamos com terceiros, exceto os prestadores de
            infraestrutura estritamente necessários para o funcionamento do
            sistema (hospedagem da aplicação e banco de dados).
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-preto">Armazenamento e retenção</h2>
          <p className="mt-2">
            Os dados ficam armazenados em um banco de dados na nuvem,
            protegido por controle de acesso, enquanto a automação
            correspondente estiver ativa ou até que o titular da conta
            solicite a remoção. Veja a página de{' '}
            <a href="/exclusao-de-dados" className="text-marca underline">
              exclusão de dados
            </a>{' '}
            para saber como solicitar isso.
          </p>
        </section>

        <section>
          <h2 className="text-lg font-semibold text-preto">Contato</h2>
          <p className="mt-2">
            Dúvidas sobre esta política ou sobre dados tratados por esta
            automação podem ser enviadas para{' '}
            <a href="mailto:mauricio.bernejo@outlook.com" className="text-marca underline">
              mauricio.bernejo@outlook.com
            </a>
            .
          </p>
        </section>
      </div>
    </main>
  )
}
