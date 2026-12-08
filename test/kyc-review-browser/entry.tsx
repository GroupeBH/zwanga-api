import React from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { baseApi } from '@/lib/features/api/baseApi';
import DiditKycReview from '@/app/(admin)/kyc/DiditKycReview';
import { FeedbackProvider } from '@/app/components/ui/Feedback';
const store = configureStore({
  reducer: { [baseApi.reducerPath]: baseApi.reducer },
  middleware: (getDefault) => getDefault().concat(baseApi.middleware),
});
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <FeedbackProvider>
      <DiditKycReview kycId="00000000-0000-4000-8000-000000000001" />
    </FeedbackProvider>
  </Provider>,
);
