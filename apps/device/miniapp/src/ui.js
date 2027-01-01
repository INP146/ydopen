/* Falcon 936x280 Dark-Zinc + Emerald/Sky design system primitives. */
export const PALETTE = {
  bgCanvas: '#090b10',
  bgHeader: '#0e121b',
  bgSidebar: '#0c1018',
  bgCard: '#131824',
  bgCardInset: '#0b0e16',
  bgTabIdle: '#101521',
  bgTabActive: '#17253b',
  border: '#1e2638',
  borderActive: '#0284c7',
  divider: '#1a2233',
  textPrimary: '#f8fafc',
  textSecondary: '#cbd5e1',
  textMuted: '#8b9bb4',
  textDim: '#64748b'
};

export const TONES = {
  emerald: { fg: '#86efac', bg: '#0b2e25', dot: '#10b981', bar: '#10b981', border: '#14533e' },
  sky: { fg: '#7dd3fc', bg: '#0c2942', dot: '#38bdf8', bar: '#0ea5e9', border: '#0369a1' },
  amber: { fg: '#fde047', bg: '#33250b', dot: '#f59e0b', bar: '#f59e0b', border: '#854d0e' },
  rose: { fg: '#fda4af', bg: '#38131d', dot: '#f43f5e', bar: '#f43f5e', border: '#9f1239' },
  slate: { fg: '#cbd5e1', bg: '#1e2636', dot: '#64748b', bar: '#64748b', border: '#334155' }
};

export function toneOf(name) {
  return TONES[name] || TONES.slate;
}

export function txt(h, value, size = 15, color = PALETTE.textSecondary, extraStyle = {}) {
  return h(
    'text',
    {
      style: {
        fontSize: size + 'px',
        color,
        ...extraStyle
      }
    },
    [String(value == null ? '' : value)]
  );
}

export function dot(h, tone = 'slate', marginRight = 6, size = 7) {
  const t = toneOf(tone);
  return h('div', {
    style: {
      width: size + 'px',
      height: size + 'px',
      borderRadius: Math.ceil(size / 2) + 'px',
      backgroundColor: t.dot,
      marginRight: marginRight + 'px',
      flexShrink: 0
    }
  });
}

export function badge(h, label, tone = 'slate', extraStyle = {}) {
  const t = toneOf(tone);
  return h(
    'div',
    {
      style: {
        height: '22px',
        paddingLeft: '8px',
        paddingRight: '8px',
        borderRadius: '5px',
        backgroundColor: t.bg,
        borderWidth: '1px',
        borderColor: t.border,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
        ...extraStyle
      }
    },
    [txt(h, label, 12, t.fg)]
  );
}

const BTN_VARIANTS = {
  primary: { bg: '#0284c7', border: '#0ea5e9', fg: '#ffffff' },
  emerald: { bg: '#059669', border: '#10b981', fg: '#ffffff' },
  amber: { bg: '#b45309', border: '#f59e0b', fg: '#fef3c7' },
  danger: { bg: '#be123c', border: '#f43f5e', fg: '#ffe4e6' },
  secondary: { bg: '#1b2333', border: '#2a364f', fg: '#e2e8f0' },
  ghost: { bg: '#141a27', border: '#20293d', fg: '#94a3b8' }
};

export function btn(h, label, onClick, opts = {}) {
  const variant = BTN_VARIANTS[opts.variant] || BTN_VARIANTS.secondary;
  const width = opts.width || 104;
  const height = opts.height || 34;
  const fontSize = opts.fontSize || 14;
  const disabled = Boolean(opts.disabled);
  return h(
    'div',
    {
      on: disabled ? {} : { click: onClick },
      style: {
        width: width + 'px',
        height: height + 'px',
        marginRight: (opts.marginRight || 0) + 'px',
        marginLeft: (opts.marginLeft || 0) + 'px',
        borderRadius: '6px',
        borderWidth: '1px',
        borderColor: disabled ? '#1c2333' : variant.border,
        backgroundColor: disabled ? '#131823' : variant.bg,
        justifyContent: 'center',
        alignItems: 'center',
        flexDirection: 'row',
        flexShrink: 0
      }
    },
    [txt(h, label, fontSize, disabled ? '#475569' : variant.fg)]
  );
}

export function card(h, children, style = {}) {
  return h(
    'div',
    {
      style: {
        backgroundColor: PALETTE.bgCard,
        borderRadius: '8px',
        borderWidth: '1px',
        borderColor: PALETTE.border,
        paddingTop: '10px',
        paddingBottom: '10px',
        paddingLeft: '11px',
        paddingRight: '11px',
        flexDirection: 'column',
        flexShrink: 0,
        ...style
      }
    },
    children
  );
}

export function progressBar(h, widthPx, percent, tone = 'emerald', extraStyle = {}) {
  const clamped = Math.min(100, Math.max(0, Number(percent) || 0));
  const fillPx = clamped <= 0 ? 0 : Math.max(6, Math.round((widthPx * clamped) / 100));
  const t = toneOf(tone);
  const barHeight = extraStyle.height || '8px';
  const barRadius = extraStyle.borderRadius || '4px';
  return h(
    'div',
    {
      style: {
        width: widthPx + 'px',
        height: barHeight,
        borderRadius: barRadius,
        backgroundColor: '#1c2436',
        flexDirection: 'row',
        alignItems: 'center',
        ...extraStyle
      }
    },
    fillPx > 0
      ? [
          h('div', {
            style: {
              width: fillPx + 'px',
              height: barHeight,
              borderRadius: barRadius,
              backgroundColor: t.bar
            }
          })
        ]
      : []
  );
}

export function hDivider(h, widthPx, marginV = 8) {
  return h('div', {
    style: {
      width: widthPx + 'px',
      height: '1px',
      backgroundColor: PALETTE.divider,
      marginTop: marginV + 'px',
      marginBottom: marginV + 'px',
      flexShrink: 0
    }
  });
}
