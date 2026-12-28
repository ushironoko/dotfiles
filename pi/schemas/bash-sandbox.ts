import {
  array,
  description,
  maxLength,
  minLength,
  object,
  pipe,
  string,
} from "@tskm/core";

export const SandboxRequestWriteParameters = object(
  {
    paths: pipe(
      array(pipe(string(), minLength(1), maxLength(4096))),
      minLength(1),
      maxLength(8),
      description(
        "Existing absolute or ~/ directories. On macOS, /private/tmp/NAME.* also grants matching trees, including future ones.",
      ),
    ),
  },
  { rest: "passthrough" },
);
