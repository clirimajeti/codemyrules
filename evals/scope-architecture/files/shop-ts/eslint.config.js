import boundaries from 'eslint-plugin-boundaries';
import tseslint from 'typescript-eslint';

export default [
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'import/resolver': { node: { extensions: ['.ts', '.js'] } },
      'boundaries/elements': [{ type: 'feature', pattern: 'src/features/*', capture: ['name'] }],
    },
    rules: {},
  },
];
