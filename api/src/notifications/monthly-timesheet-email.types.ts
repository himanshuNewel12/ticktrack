export interface MonthlyReviewEmail {
  period: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  confirmationDeadline: string;
  reviewUrl: string;
  employees: {
    employeeName: string;
    employeeEmail: string;
    missingDates: string[];
  }[];
}

export interface MonthlyHRRow {
  employeeName: string;
  employeeEmail: string;
  employeeCode: string | null;
  departmentName: string | null;
  reportingAuthorityName: string | null;
  originalDates: string[];
  confirmedDates: string[];
  status: string;
  reason: string | null;
  deductionDays: number | null;
}

export interface MonthlyHREmail {
  period: string;
  periodLabel: string;
  periodStart: string;
  periodEnd: string;
  reportUrl: string;
  rows: MonthlyHRRow[];
}
