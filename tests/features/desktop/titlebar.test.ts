import { preferences, titlebarMode } from '@cv/core/desktop'
import { describe, expect, test } from 'bun:test'

describe('desktop titlebar preferences', () => {
  test('defaults customTitlebarButtons to false and preserves explicit truthy values', () => {
    expect(preferences({}).customTitlebarButtons).toBe(false)
    expect(preferences({ customTitlebarButtons: true }).customTitlebarButtons).toBe(true)
    expect(preferences({ customTitlebarButtons: false }).customTitlebarButtons).toBe(
      false,
    )
  })

  test('resolves titlebar mode with native decorations taking precedence', () => {
    expect(titlebarMode({ nativeDecorations: false, customTitlebarButtons: false }))
      .toBe('overlay')
    expect(titlebarMode({ nativeDecorations: false, customTitlebarButtons: true }))
      .toBe('custom')
    expect(titlebarMode({ nativeDecorations: true, customTitlebarButtons: false }))
      .toBe('native')
    expect(titlebarMode({ nativeDecorations: true, customTitlebarButtons: true }))
      .toBe('native')
  })
})
