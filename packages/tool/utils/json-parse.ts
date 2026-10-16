import { parse as partialParse } from "partial-json";

const VALID_JSON_ESCAPES = new Set(['"', "\\", "/", "b", "f", "n", "r", "t", "u"]);

function isControlCharacter(char: string): boolean {
    const codePoint = char.codePointAt(0);
    return codePoint !== undefined && codePoint >= 0x00 && codePoint <= 0x1f;
}

function escapeControlCharacter(char: string): string {
    switch (char) {
        case "\b":
            return "\\b";
        case "\f":
            return "\\f";
        case "\n":
            return "\\n";
        case "\r":
            return "\\r";
        case "\t":
            return "\\t";
        default:
            return `\\u${char.codePointAt(0)?.toString(16).padStart(4, "0") ?? "0000"}`;
    }
}

/** 修复 JSON 字符串中的原始控制字符和无效反斜杠转义。 */
export function repairJson(json: string): string {
    let repaired = "";
    let inString = false;

    for (let index = 0; index < json.length; index++) {
        const char = json[index];

        if (!inString) {
            repaired += char;
            if (char === '"') {
                inString = true;
            }
            continue;
        }

        if (char === '"') {
            repaired += char;
            inString = false;
            continue;
        }

        if (char === "\\") {
            const nextChar = json[index + 1];
            if (nextChar === undefined) {
                repaired += "\\\\";
                continue;
            }

            if (nextChar === "u") {
                const unicodeDigits = json.slice(index + 2, index + 6);
                if (/^[0-9a-fA-F]{4}$/.test(unicodeDigits)) {
                    repaired += `\\u${unicodeDigits}`;
                    index += 5;
                    continue;
                }
            }

            if (VALID_JSON_ESCAPES.has(nextChar)) {
                repaired += `\\${nextChar}`;
                index += 1;
                continue;
            }

            repaired += "\\\\";
            continue;
        }

        repaired += isControlCharacter(char) ? escapeControlCharacter(char) : char;
    }

    return repaired;
}

export function parseJsonWithRepair<T>(json: string): T {
    try {
        return JSON.parse(json) as T;
    } catch (error) {
        const repairedJson = repairJson(json);
        if (repairedJson !== json) {
            return JSON.parse(repairedJson) as T;
        }
        throw error;
    }
}

export interface StreamingJsonParseResult<T> {
    value: T;
    success: boolean;
}

/** 解析可能不完整的 JSON；需要执行工具时可同时获取解析是否成功。 */
export function parseStreamingJson<T = Record<string, unknown>>(partialJson: string | undefined): T;
export function parseStreamingJson<T = Record<string, unknown>>(
    partialJson: string | undefined,
    options: { withStatus: true }
): StreamingJsonParseResult<T>;
export function parseStreamingJson<T = Record<string, unknown>>(
    partialJson: string | undefined,
    options?: { withStatus: true }
): T | StreamingJsonParseResult<T> {
    const finish = (value: T, success: boolean): T | StreamingJsonParseResult<T> =>
        options?.withStatus ? { value, success } : value;
    const failed = (): T | StreamingJsonParseResult<T> => finish({} as T, false);

    if (!partialJson || partialJson.trim() === "") {
        return failed();
    }

    try {
        return finish(parseJsonWithRepair<T>(partialJson), true);
    } catch {
        try {
            const result = partialParse(partialJson);
            if (result !== undefined && result !== null &&
                !(typeof result === 'object' && !Array.isArray(result) &&
                    Object.keys(result).length === 0)) {
                return finish(result as T, true);
            }
        } catch {
            // 原文本解析失败后继续尝试修复文本。
        }
        try {
            const result = partialParse(repairJson(partialJson));
            if (result !== undefined && result !== null &&
                !(typeof result === 'object' && !Array.isArray(result) &&
                    Object.keys(result).length === 0)) {
                return finish(result as T, true);
            }
        } catch {
            // 所有解析方式均失败时返回显式失败状态。
        }
        return failed();
    }
}
