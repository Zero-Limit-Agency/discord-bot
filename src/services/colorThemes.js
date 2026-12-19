/*
 * Color themes for the server builder. Templates are drawn with the
 * reference blue scale below (dark -> light). Choosing a theme maps every
 * color of that scale to the same shade of the theme, so the hierarchy of
 * roles keeps its contrast whatever the color. Other colors (gold, greys,
 * purple of a specific role) are kept on purpose.
 */

const REFERENCE_SCALE = ['03358A', '0461EA', '2D8CF0', '31A5F8', '5AB4F9', '8CCBFB', 'A9D8FC'];

const THEMES = {
  bleu: { label: 'Bleu (Zero Limit)', scale: REFERENCE_SCALE },
  rouge: { label: 'Rouge', scale: ['7A0B12', 'C1121F', 'E5383B', 'EF5A5C', 'F48486', 'F8ADAE', 'FBD0D1'] },
  violet: { label: 'Violet', scale: ['3C096C', '5A189A', '7B2CBF', '9D4EDD', 'B57EE5', 'C8A2EC', 'DCC7F3'] },
  vert: { label: 'Vert', scale: ['0B4F2E', '138A4E', '1FB866', '3FCB80', '6CD89D', '99E5BB', 'C2F0D6'] },
  orange: { label: 'Orange', scale: ['8A3B00', 'E85D04', 'F48C06', 'FAA307', 'FBB73C', 'FCCB72', 'FDDFA8'] },
  rose: { label: 'Rose', scale: ['7A0A3E', 'C9184A', 'FF4D6D', 'FF758F', 'FF8FA3', 'FFB3C1', 'FFCCD5'] },
  turquoise: { label: 'Turquoise', scale: ['045A5A', '0A9396', '14B8B8', '2EC4C4', '5DD3D3', '8DE1E1', 'BCEEEE'] },
  or: { label: 'Or', scale: ['6B4E00', 'B8860B', 'D4AF37', 'E2C15A', 'EBCF7E', 'F2DDA3', 'F8EBC8'] },
  sombre: { label: 'Sombre (gris)', scale: ['1C1C1E', '3A3A3C', '5A5A5E', '7C7C80', '9E9EA3', 'C0C0C4', 'E0E0E3'] },
};

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const normalizeHex = (value) => String(value || '').trim().replace(/^#/, '').replace(/^0x/i, '').toUpperCase();

const normalizeThemeName = (value) => {
  const key = String(value || '').trim().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return Object.prototype.hasOwnProperty.call(THEMES, key) ? key : null;
};

const listColorThemes = () => Object.entries(THEMES).map(([value, theme]) => ({
  value,
  label: theme.label,
  color: `#${theme.scale[1]}`,
}));

/** Main color of a theme as an integer (for embeds). */
const getThemeColor = (themeName) => {
  const key = normalizeThemeName(themeName);
  return key ? Number.parseInt(THEMES[key].scale[1], 16) : null;
};

const recolor = (value, scale) => {
  const index = REFERENCE_SCALE.indexOf(normalizeHex(value));
  return index === -1 ? value : `#${scale[index]}`;
};

const recolorNumber = (value, scale) => {
  if (!Number.isInteger(value)) {
    return recolor(value, scale);
  }

  const index = REFERENCE_SCALE.indexOf(value.toString(16).padStart(6, '0').toUpperCase());
  return index === -1 ? value : Number.parseInt(scale[index], 16);
};

/**
 * Returns a recolored copy of the template. The theme comes from the setup
 * option first, then the template's own "theme" field. Without a theme the
 * template is returned unchanged.
 */
const applyColorTheme = (template, requestedTheme = null) => {
  const warnings = [];

  if (!isPlainObject(template)) {
    return { template, warnings };
  }

  if (requestedTheme && !normalizeThemeName(requestedTheme)) {
    warnings.push(`Unknown color theme "${requestedTheme}" was ignored.`);
  }

  const themeName = normalizeThemeName(requestedTheme) || normalizeThemeName(template.theme);

  if (!themeName) {
    return { template, warnings };
  }

  const { scale } = THEMES[themeName];
  const branding = isPlainObject(template.branding) ? template.branding : {};
  const result = {
    ...template,
    theme: themeName,
    // A theme chosen at setup time sets the server's color; otherwise the
    // template's explicit branding color wins.
    branding: {
      ...branding,
      color: requestedTheme || !branding.color ? `#${scale[1]}` : recolor(branding.color, scale),
    },
  };

  if (Array.isArray(template.roles)) {
    result.roles = template.roles.map((role) => (isPlainObject(role) && role.color
      ? { ...role, color: recolor(role.color, scale) }
      : role));
  }

  if (Array.isArray(template.welcomeEmbeds)) {
    result.welcomeEmbeds = template.welcomeEmbeds.map((embed) => (isPlainObject(embed) && embed.color !== undefined
      ? { ...embed, color: recolorNumber(embed.color, scale) }
      : embed));
  }

  return { template: result, warnings };
};

module.exports = {
  REFERENCE_SCALE,
  THEMES,
  applyColorTheme,
  getThemeColor,
  listColorThemes,
  normalizeThemeName,
};
