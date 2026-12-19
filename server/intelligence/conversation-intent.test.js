import test from 'node:test'
import assert from 'node:assert/strict'
import { classifyConversation, conversationSystemPrompt } from './conversation-intent.js'

test('everyday app question is direct conversation, not browser clarification', () => {
  const result = classifyConversation('Is there anything in WhatsApp you can turn on so that the person you are chatting when the person chat you, you won\'t be seeing the person notifications, what is it called, or you will not be seeing the person messages.')
  assert.equal(result.route, 'direct')
  assert.equal(result.kind, 'question')
})

test('lessons, pidgin and followups answer directly', () => {
  assert.equal(classifyConversation('Teach me Hooke law for JAMB, I no understand').kind, 'teach')
  assert.equal(classifyConversation('Abeg explain wetin be photosynthesis').route, 'direct')
  assert.equal(classifyConversation('Give me an example', { history: [{ role: 'assistant', content: 'Hooke law...' }] }).kind, 'followup')
  assert.equal(classifyConversation('Should I mute or archive this chat?').route, 'direct')
})

test('explicit browsing and current facts still browse', () => {
  for (const message of [
    'Open YouTube and tell me MrBeast subscriber count',
    'Search YouTube for alphatekx',
    'What is the latest Guardian news today?',
    'Check the price of AirPods Pro on Konga',
    'Use your browser only and open Wikipedia',
  ]) assert.equal(classifyConversation(message).route, 'browse', message)
})

test('actions remain action route', () => {
  assert.equal(classifyConversation('Send an email to Alex').route, 'action')
  assert.equal(classifyConversation('Generate an image of a red car').route, 'action')
})

test('lesson prompt uses picture then exact statement', () => {
  const prompt = conversationSystemPrompt({ classification: classifyConversation('Teach me Pascal principle for JAMB') })
  assert.match(prompt, /picture\/hand analogy/)
  assert.match(prompt, /exact WAEC\/JAMB-ready statement/)
  assert.match(prompt, /Do NOT ask which site/)
})
