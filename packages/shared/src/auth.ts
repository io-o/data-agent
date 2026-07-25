import { z } from 'zod'

export const usernameSchema = z
  .string()
  .trim()
  .min(3, '用户名至少 3 位')
  .max(32, '用户名最多 32 位')
  .regex(/^\w+$/, '用户名只能包含字母、数字和下划线')

export const passwordSchema = z
  .string()
  .min(8, '密码至少 8 位')
  .max(72, '密码最多 72 位')

export const registerRequestSchema = z.object({
  username: usernameSchema,
  password: passwordSchema,
})

export const loginRequestSchema = registerRequestSchema

export const authUserSchema = z.object({
  id: z.string().uuid(),
  username: usernameSchema,
})

export const authResponseSchema = z.object({
  user: authUserSchema,
})

export type RegisterRequest = z.infer<typeof registerRequestSchema>
export type LoginRequest = z.infer<typeof loginRequestSchema>
export type AuthUser = z.infer<typeof authUserSchema>
export type AuthResponse = z.infer<typeof authResponseSchema>
