# A04 (#13) — follow-up and final-report surface

The existing reply action remains a message; the new explicit action submits a PLAN in the selected thread. Retries of the same input reuse a request ID within the mounted page. The administrator timeline now includes the latest completed SYNTHESIZE result, even when its report was stored without thread_id. No automatic external action or approval bypass is introduced.

UNIT/MOCK: extend chat test. SQL migration is exercised by existing integration bootstrap; dedicated synthesis-result scenario and actual browser/AI round trip are still needed. D01/D03/D08/D10/D15/D16/D24 and T09–T12 remain partial. Dependencies: #21–23, A07. No production apply. Automatic low-risk finalization, fallback planner, child request, verification generation and follow-up engine remain open.
