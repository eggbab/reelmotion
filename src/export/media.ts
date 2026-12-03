/**
 * 영상 처리 라이브러리(Mediabunny, 약 0.5MB)를 쓰는 것들의 들머리 — 편집기가 영상이 들어온 뒤에 따로 받는 한 파일로 묶인다.
 * 내보내기와 소리 꺼내기를 저마다 따로 받게 하면 라이브러리가 제 파일로 떨어져 나가고 첫 화면의 파일도 쪼개진다
 * (2026-12-03 빌드에서 확인) — 그래서 둘 다 여기로 받는다. 인터넷 없이 쓰려고 미리 받아 두는 목록에도 이 파일이 들어 있다(src/pwa/routes.ts).
 */
export * from './exportVideo'
export { streamToMono16k } from '../speech/stream'
