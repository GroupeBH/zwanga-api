// Isolated browser host: actual admin components, RTK API, cookies and feedback.
// No Next server, real login, persisted browser profile, or production configuration.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { baseApi } from '@/lib/features/api/baseApi';
import SmsMarketingWorkspace from '@/app/(admin)/sms-marketing/SmsMarketingWorkspace';
import { FeedbackProvider } from '@/app/components/ui/Feedback';

const store = configureStore({
  reducer: { [baseApi.reducerPath]: baseApi.reducer },
  middleware: (getDefault) => getDefault().concat(baseApi.middleware),
});
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <FeedbackProvider>
      <SmsMarketingWorkspace />
    </FeedbackProvider>
  </Provider>,
);
