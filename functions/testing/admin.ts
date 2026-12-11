// Re-exports for the tests in test/functions/. Tests live outside functions/, so they cannot import
// firebase-admin themselves. Not part of the build and not deployed (firebase.json ignore).
export { deleteApp, getApps, initializeApp } from 'firebase-admin/app';
export { getFirestore, Timestamp } from 'firebase-admin/firestore';
export type { DocumentReference, Firestore } from 'firebase-admin/firestore';
