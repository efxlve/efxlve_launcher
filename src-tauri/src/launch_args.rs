//! Splits a user-typed launch-parameter line into process arguments.
//!
//! The Manage screen stores one string (`-novid -dx11 -name "Player One"`).
//! Splitting on whitespace turns the quoted value into two arguments, so the
//! game never receives the pair it expects. This follows the POSIX shell rules
//! the store CLIs use: whitespace separates, single quotes keep everything
//! literal, double quotes keep whitespace but allow `\"` and `\\`, and a
//! backslash outside quotes escapes the next character.

/// Splits one launch-parameter line into argv entries.
pub fn split_launch_args(input: &str) -> Vec<String> {
    let mut args: Vec<String> = Vec::new();
    let mut current = String::new();
    let mut in_arg = false;
    let mut chars = input.chars().peekable();

    while let Some(ch) = chars.next() {
        match ch {
            c if c.is_whitespace() => {
                if in_arg {
                    args.push(std::mem::take(&mut current));
                    in_arg = false;
                }
            }
            '\'' => {
                in_arg = true;
                for next in chars.by_ref() {
                    if next == '\'' {
                        break;
                    }
                    current.push(next);
                }
            }
            '"' => {
                in_arg = true;
                while let Some(next) = chars.next() {
                    match next {
                        '"' => break,
                        '\\' => {
                            // Inside double quotes a backslash only protects a
                            // quote or another backslash; a Windows path keeps
                            // its own backslashes.
                            match chars.peek() {
                                Some('"') | Some('\\') => {
                                    current.push(chars.next().unwrap_or('\\'));
                                }
                                _ => current.push('\\'),
                            }
                        }
                        other => current.push(other),
                    }
                }
            }
            '\\' => {
                in_arg = true;
                // A Windows path keeps its separators; only a backslash before
                // whitespace or a quote is an escape. Eating every backslash
                // would turn `-logdir C:\Logs` into `C:Logs`.
                match chars.peek() {
                    Some(next) if next.is_whitespace() || matches!(next, '\'' | '"' | '\\') => {
                        current.push(chars.next().unwrap_or('\\'));
                    }
                    _ => current.push('\\'),
                }
            }
            other => {
                in_arg = true;
                current.push(other);
            }
        }
    }
    if in_arg {
        args.push(current);
    }
    args
}

#[cfg(test)]
mod tests {
    use super::split_launch_args;

    fn split(input: &str) -> Vec<String> {
        split_launch_args(input)
    }

    #[test]
    fn splits_plain_arguments() {
        assert_eq!(split("-novid  -dx11"), ["-novid", "-dx11"]);
        assert!(split("  ").is_empty());
        assert!(split("").is_empty());
    }

    #[test]
    fn quotes_group_one_argument() {
        assert_eq!(
            split(r#"-name "Player One" -windowed"#),
            ["-name", "Player One", "-windowed"]
        );
        assert_eq!(split("'two words'"), ["two words"]);
        assert_eq!(split(r#""""#), [""]);
    }

    #[test]
    fn escapes_are_unwrapped() {
        assert_eq!(split(r#""say \"hi\"""#), [r#"say "hi""#]);
        assert_eq!(split(r#"C:\Games\My Game"#), [r"C:\Games\My", "Game"]);
        assert_eq!(split(r#""C:\Games\Game""#), [r"C:\Games\Game"]);
        assert_eq!(split(r#"-logdir C:\Logs"#), ["-logdir", r"C:\Logs"]);
    }

    #[test]
    fn an_unterminated_quote_keeps_the_rest() {
        assert_eq!(split("-name \"Player"), ["-name", "Player"]);
    }
}
