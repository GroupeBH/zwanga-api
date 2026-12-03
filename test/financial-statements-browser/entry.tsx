// Real admin workspace and API client against the disposable local test backend.
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Provider } from 'react-redux';
import { configureStore } from '@reduxjs/toolkit';
import { baseApi } from '@/lib/features/api/baseApi';
import FinancialStatementsWorkspace from '@/app/(admin)/etats-financiers/FinancialStatementsWorkspace';
import { FeedbackProvider } from '@/app/components/ui/Feedback';
import '@/app/styles/globals.css';
const store = configureStore({
  reducer: { [baseApi.reducerPath]: baseApi.reducer },
  middleware: (getDefault) => getDefault().concat(baseApi.middleware),
});
createRoot(document.getElementById('root')!).render(
  <Provider store={store}>
    <FeedbackProvider>
      <FinancialStatementsWorkspace />
    </FeedbackProvider>
  </Provider>,
);
