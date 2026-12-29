// Địa chỉ API duy nhất của app (trước đây ghi cứng us-central1-project2-197c0.cloudfunctions.net ở 5 file).
//
// Từ 2026-11-28 app gọi Cloudflare Worker "lawapi" (D:\Code\lawServer\api\worker). Worker chuyển tới API
// trên VM Oracle, VM lỗi thì tự chuyển về Cloud Functions cũ (đọc Mongo công ty). Đổi máy chủ chỉ cần
// sửa Worker, KHÔNG phải phát hành app.
export const API_BASE = 'https://lawapi.lawmachine.workers.dev/lm';

// Cloud Functions cũ: chỉ để tham khảo / quay lại khẩn cấp.
export const LEGACY_FUNCTIONS_BASE = 'https://us-central1-project2-197c0.cloudfunctions.net';
