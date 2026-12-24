// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import { Icon } from '../src/components/icons.js'

it('带标题的独立图标保留图片语义和 SVG 属性', () => {
  render(<Icon name="review" title="文件审查" size={20} />)

  const icon = screen.getByRole('img', { name: '文件审查' })
  expect(icon).not.toHaveAttribute('aria-hidden')
  expect(icon).toHaveAttribute('focusable', 'false')
  expect(icon).toHaveAttribute('width', '20')
  expect(icon).toHaveAttribute('height', '20')
  expect(icon).toHaveAttribute('stroke', 'currentColor')
  expect(icon).toHaveAttribute('stroke-width', '1.7')
})
