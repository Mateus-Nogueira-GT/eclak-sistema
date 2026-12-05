import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    rules: {
      // Efeito com arrow de expressão devolve o valor da expressão, e o React o guarda como limpeza: com
      // scrollIntoView({ behavior: "smooth" }) o Chrome devolve uma Promise e a saída da tela quebra com
      // "i is not a function". O corpo do efeito vai sempre entre chaves.
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "CallExpression[callee.name=/^use(Layout|Insertion)?Effect$/] > ArrowFunctionExpression.arguments:first-child[body.type!='BlockStatement']",
          message: "Use chaves no corpo do efeito: o valor de uma arrow de expressão vira a função de limpeza do React.",
        },
        {
          selector:
            "CallExpression[callee.object.name='React'][callee.property.name=/^use(Layout|Insertion)?Effect$/] > ArrowFunctionExpression.arguments:first-child[body.type!='BlockStatement']",
          message: "Use chaves no corpo do efeito: o valor de uma arrow de expressão vira a função de limpeza do React.",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
