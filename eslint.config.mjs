import nextVitals from 'eslint-config-next/core-web-vitals'

export default [
  ...nextVitals,
  { rules: { '@next/next/no-img-element': 'off', '@next/next/no-page-custom-font': 'off' } },
]
