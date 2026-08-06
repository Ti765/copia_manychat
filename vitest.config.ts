import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
  resolve: {
    alias: {
      '@': resolve(__dirname, '.'),
      // server-only lança erro fora da condição "react-server" do Next —
      // nos testes (Vitest puro) isso derrubaria qualquer import de
      // lib/env.ts sem trazer nenhuma proteção real, então aponta para o
      // stub vazio que o próprio pacote publica para esse caso.
      'server-only': resolve(__dirname, 'node_modules/server-only/empty.js'),
    },
  },
})
