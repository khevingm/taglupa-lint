import { sendToData } from '../utils/tracking';

export function login(method) {
  sendToData('login', { method });
}

export function signUp() {
  sendToData('sign_up', { method: 'email' });
}
