import { Category } from '@prisma/client'
import { DuplicateCategories } from '../../utils/category-name'

export interface CreateCategoryDTO {
    name: string
    color: string
    type: 'INCOME' | 'EXPENSE'
    icon?: string
    // Transferência/pagamento de fatura: dinheiro que sai de um lado e entra
    // no outro, sem representar receita/despesa real. Só categorias de
    // sistema (ensureSystemCategory no frontend) passam isso — categorias
    // comuns criadas pelo usuário nunca setam essa flag.
    excludedFromTotals?: boolean
    // Grupo do plano do mês — só categoria de despesa.
    groupId?: string | null
}

// `reused`: já existia uma com esse nome, e ela foi devolvida no lugar de criar.
export type CreatedCategory = Category & { reused?: boolean }

export interface ICategoryUseCase {
    create(userId: string, data: CreateCategoryDTO): Promise<CreatedCategory>
    findDuplicates(userId: string): Promise<DuplicateCategories[]>
    merge(userId: string, id: string, mergeCategoryId: string): Promise<Category>
    findAll(userId: string): Promise<Category[]>
    findById(userId: string, id: string): Promise<Category>
    update(userId: string, id: string, data: Partial<CreateCategoryDTO>): Promise<Category>
    delete(userId: string, id: string): Promise<Category>
}
