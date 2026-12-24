import axios from 'axios';
import { signInAgain } from '@shared/js/sign-in.js';

const api = axios.create({ baseURL: '/api' });
api.interceptors.response.use(undefined, signInAgain);

/** What to tell the user about a request that failed. */
export const reason = (e) => e.response?.data?.error
  || (e.response ? `The server answered with error ${e.response.status}.` : 'Could not reach the server.');

export const getNotifications = () => api.get('/notifications', { timeout: 15000 }).then(r => r.data);

export const createNotification = (data) => api.post('/notifications', data).then(r => r.data);

export const updateNotification = (id, data) => api.patch(`/notifications/${id}`, data).then(r => r.data);

export const cancelNotification = (id) => api.delete(`/notifications/${id}`).then(r => r.data);

/** Takes a cancellation back. With no time given it goes on as before. */
export const restoreNotification = (id) => api.post(`/notifications/${id}/restore`).then(r => r.data);

export const fireNotification = (id) => api.post(`/notifications/${id}/fire`).then(r => r.data);

export const getStatus = () => api.get('/notifications/status', { timeout: 15000 }).then(r => r.data);

export const getHistory = (before) => api.get('/notifications/history', { params: { before }, timeout: 15000 }).then(r => r.data);
