/** Meta template names: a lowercase letter, then lowercase letters, digits or underscores. */
export const META_TEMPLATE_NAME_PATTERN = '[a-z][a-z0-9_]{0,511}';
const META_TEMPLATE_NAME = new RegExp(`^${META_TEMPLATE_NAME_PATTERN}$`);

export const isMetaTemplateName = (name: string): boolean => META_TEMPLATE_NAME.test(name);
