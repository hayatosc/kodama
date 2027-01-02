const TRIVIAL_ACK =
  /^(?:ok|okay|thanks|thank you|thx|ありがとう|ありがとうございます|了解|りょうかい|わかった|分かった|承知|承知しました|うん|はい|yes|yep|sure|こんにちは|こんばんは|おはよう|おはようございます|hello|hi|hey|よろしく|よろしくお願いします)(?:\s+(?:all|everyone|team))?[!！。.\s]*$/iu

export function isTrivialAcknowledgement(content: string): boolean {
  const text = content.trim()
  return text.length <= 32 && TRIVIAL_ACK.test(text)
}

const AFFIRMATION =
  /^(?:ok|okay|うん|はい|yes|yep|sure|よろしく|よろしくお願いします)(?:\s+(?:all|everyone|team))?[!！。.\s]*$/iu

export function isShortAffirmation(content: string): boolean {
  return isTrivialAcknowledgement(content) && AFFIRMATION.test(content.trim())
}
