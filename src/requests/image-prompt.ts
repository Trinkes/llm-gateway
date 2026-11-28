// [fork] W29: sd-cpp reads native settings from this tag in the prompt and
// applies them after `size` and `n`, so they would get past the size cap and
// the price.
export const NATIVE_SETTINGS_TAG = "<sd_cpp_extra_args>";

/**
 * Why an image prompt is refused, or undefined when it is fine. The tag is
 * refused, not stripped: what is left after stripping could form a new one.
 */
export function imagePromptError(prompt: string): string | undefined {
  return prompt.includes(NATIVE_SETTINGS_TAG)
    ? `prompt must not contain ${NATIVE_SETTINGS_TAG}`
    : undefined;
}
