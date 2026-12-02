/** 对象名称来自这份报告已有权读取的模板字段。旧报告没有该字段时用对象键。 */
export function reportSubjectName(inputs: unknown): string | undefined {
  if (!inputs || typeof inputs !== 'object' || !('fields' in inputs)) return undefined;
  const fields = inputs.fields;
  if (!fields || typeof fields !== 'object' || !('subject_name' in fields)) return undefined;
  return typeof fields.subject_name === 'string' ? fields.subject_name.trim().slice(0, 120) || undefined : undefined;
}
